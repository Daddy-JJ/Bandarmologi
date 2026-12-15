"""Bandarmology position intelligence, broker dominance, and scenario engine (Python stdlib).

Mengadaptasi model analisis kampanye broker v2 agar selaras dengan konvensi proyek:
  - Semua unit broker dalam LOT (1 lot = 100 lembar); volume EOD dalam lembar (shares).
  - Mengukur akumulator inti (`leader`) vs kandidat audit (`leaderCandidate`) tanpa
    mempromosikan broker minoritas di luar Top-3 net buy atau di bawah 1% volume window.
  - Memisahkan metrik Fakta/Estimasi dari Decision Engine v1 (rating A-D & trading plan).
  - Menghasilkan skenario proyeksi `R1`/`MAX` berbasis absorpsi & ATR dengan validasi
    fraksi BEI (`null` jika invalid) serta ringkasan insight Bahasa Indonesia desk.
"""
from __future__ import annotations

import json
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from math import ceil, floor, isfinite
from pathlib import Path
from statistics import mean
from typing import Any, Mapping, Sequence

ROOT = Path(__file__).resolve().parents[1]
CONFIG_PATH = ROOT / 'data' / 'config' / 'bandar_rules.json'

DEFAULT_RULES: dict[str, Any] = {
    'rules_version': 'bandar-2.0.0',
    'window_sessions': 21,
    'verification_horizon_sessions': 10,
    'minimum_coverage': 0.80,
    'minimum_net_buy_consistency': 0.55,
    'minimum_bandar_share': 0.01,
    'minimum_turnover_idr_window': 1_000_000_000,
    'minimum_net_lot_fraction_of_gross_lot': 0.10,
    'net_cost_vwap_tolerance': 0.05,
    'base_premium_fraction': 0.05,
    'atr_premium_multiple': 1.0,
    'r1_max_atr_from_net_cost': 2.0,
    'max_max_atr_from_net_cost': 3.0,
    'r1_max_atr_from_market': 3.0,
    'max_max_atr_from_market': 5.0,
    'papan_damping_r1': 0.5,
    'max_absorption_days': 20.0,
    'price_above_bandar_cost_gap_pct': 12.0,
    'leader_top_net_buy_rank': 3,
    'flow_windows_sessions': [3, 5, 21],
    'top_broker_counts': [1, 3, 5],
    'net_tilt_accumulation_threshold': 0.15,
    'net_tilt_distribution_threshold': -0.15,
}

TICK_BANDS: tuple[tuple[float, int], ...] = (
    (200.0, 1),
    (500.0, 2),
    (2000.0, 5),
    (5000.0, 10),
)
TICK_ABOVE_5000 = 25

FLOW_PHASE_LABELS_ID: dict[str, str] = {
    'ACCELERATING': 'Meningkat (Akselerasi)',
    'FADING': 'Melambat (Fading)',
    'REVERSING': 'Berbalik Arah',
    'UNAVAILABLE': 'Belum Terukur',
}

FLAG_DESCRIPTIONS_ID: dict[str, str] = {
    'NO_CAMPAIGN': 'Belum ada broker dengan arus beli net pada jendela 21 sesi.',
    'WINDOW_VOLUME_UNAVAILABLE': 'Volume EOD pada jendela belum tersedia untuk menghitung porsi lot broker.',
    'LEADER_NOT_MATERIAL': 'Porsi net lot kandidat teratas di bawah 1% total volume window; tidak cukup material untuk menggerakkan tren.',
    'CANDIDATE_FAILED_CAMPAIGN_GATES': 'Kandidat pembeli teratas belum lolos cakupan sesi ≥80%, konsistensi ≥55%, atau net cost wajar.',
    'BANDAR_UNDERWATER': 'Harga pasar saat ini berada di bawah estimasi net cost akumulator (posisi rugi mengambang; bukan sinyal beli otomatis).',
    'PRICE_ABOVE_BANDAR_COST': 'Harga pasar sudah >12% di atas estimasi net cost akumulator; waspadai risiko taking profit/distribusi.',
    'R1_CAPPED_ATR': 'Skenario R1 dibatasi plafon volatilitas (maksimal 2× ATR14 di atas estimasi net cost).',
    'MAX_CAPPED_ATR': 'Skenario Maks dibatasi plafon volatilitas (maksimal 3× ATR14 di atas estimasi net cost).',
    'R1_CAPPED_MARKET_ATR': 'Skenario R1 dibatasi jarak realistis dari harga pasar (maksimal 3× ATR14).',
    'MAX_CAPPED_MARKET_ATR': 'Skenario Maks dibatasi jarak dari harga pasar (maksimal 5× ATR14).',
    'R1_BELOW_MARKET': 'Proyeksi R1 berada di bawah/setara harga pasar saat ini sehingga level skenario dinonaktifkan (null).',
    'MAX_BELOW_MARKET': 'Proyeksi Maks berada di bawah harga pasar saat ini sehingga level skenario dinonaktifkan (null).',
    'ATR_UNAVAILABLE_PREMIUM_BASE_ONLY': 'ATR14 belum tersedia; kalkulasi proyeksi memakai dasar premium 5% saja.',
    'ABSORPTION_CAPPED': 'Estimasi hari absorpsi dibatasi pada batas atas 20 hari transaksi.',
    'PAPAN_TERM_UNAVAILABLE': 'Komponen papan absorpsi tidak tersedia karena rata-rata volume lot harian belum terukur.',
    'TOP1_SELL_EXCEEDS_TOP1_BUY': 'Nilai jual bersih broker #1 lebih besar daripada beli bersih broker #1 pada jendela 21 sesi.',
    'LIQUIDITY_BELOW_FLOOR': 'Nilai transaksi total jendela di bawah batas likuiditas minimum Rp 1 miliar.',
    'HIGH_CHURN_LOW_PURITY': 'Rasio akumulasi bersih terhadap total transaksi (Net-to-Gross Purity) di bawah 15%; pola mengarah ke tek-tok/market-making.',
    'FLOW_TAPE_DIVERGENCE': 'Arus broksum 21D tercatat akumulasi, namun Tape Reading Tick Asing dan/atau Order Book OBI5 menunjukkan tekanan jual.',
    'LIQUIDITY_SLIPPAGE_HIGH': 'Spread Order Book > 60 bps atau dampak beli tinggi; biaya slippage eksekusi perlu diwaspadai.',
    'EXECUTION_EVIDENCE_UNAVAILABLE': 'Proyeksi hanya memetakan skenario absorpsi broker — keputusan entry & Stop Loss tetap tunduk pada Decision Engine v1.',
}

COST_ZONES: tuple[str, ...] = (
    'DISKON_UNDERWATER',
    'IDEAL_NEAR_COST',
    'LANJUT_TERUKUR',
    'EXTENDED_RAWAN_TP',
)


def classify_cost_zone(cost_gap_pct: float | None) -> str | None:
    """Classify price position relative to 21D accumulator estimated net cost."""
    if not _num(cost_gap_pct):
        return None
    gap = float(cost_gap_pct)
    if gap < -2.0:
        return 'DISKON_UNDERWATER'
    if gap <= 5.0:
        return 'IDEAL_NEAR_COST'
    if gap <= 12.0:
        return 'LANJUT_TERUKUR'
    return 'EXTENDED_RAWAN_TP'


def load_rules(config_path: Path = CONFIG_PATH) -> dict[str, Any]:
    rules = dict(DEFAULT_RULES)
    if config_path.is_file():
        loaded = json.loads(config_path.read_text(encoding='utf-8'))
        if isinstance(loaded, dict):
            rules.update(loaded)
    return rules


def _num(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and isfinite(x)


def tick_size(price: float) -> int:
    if not _num(price) or price <= 0:
        raise ValueError(f'Harga tidak valid untuk fraksi IDX: {price}')
    for limit, tick in TICK_BANDS:
        if price < limit:
            return tick
    return TICK_ABOVE_5000


def round_tick(price: float, direction: str = 'nearest', _depth: int = 0) -> int:
    if _depth > 3:
        return int(round(price))
    tick = tick_size(price)
    if direction == 'up':
        out = int(ceil(price / tick)) * tick
    elif direction == 'down':
        out = int(floor(price / tick)) * tick
    else:
        out = int(round(price / tick)) * tick
    if out <= 0:
        out = tick
    if tick_size(out) != tick:
        return round_tick(out, direction, _depth + 1)
    return out


def compute_atr14(bars: Sequence[Mapping[str, Any]], period: int = 14) -> float | None:
    if len(bars) < period + 1:
        return None
    window = bars[-(period + 1):]
    trs: list[float] = []
    for i in range(1, len(window)):
        cur, prev = window[i], window[i - 1]
        h, l, pc = cur.get('high'), cur.get('low'), prev.get('close')
        if not (_num(h) and _num(l) and _num(pc)):
            return None
        trs.append(max(float(h) - float(l), abs(float(h) - float(pc)), abs(float(l) - float(pc))))
    return mean(trs) if trs else None


def _aggregate_window(
    rows_by_date: Mapping[str, Mapping[str, Any]],
    window_sessions: Sequence[str],
    rules: Mapping[str, Any],
) -> dict[str, Any]:
    expected = len(window_sessions)
    buy_val = sell_val = 0.0
    buy_lot = sell_lot = 0.0
    has_lots = True
    buy_days = sell_days = flat_days = observed = 0
    saw_row_with_lots = False

    for d in window_sessions:
        row = rows_by_date.get(d)
        if not row:
            continue
        bv, sv = row.get('buyValue'), row.get('sellValue')
        if not (_num(bv) and _num(sv) and bv >= 0 and sv >= 0):
            continue
        observed += 1
        buy_val += float(bv)
        sell_val += float(sv)
        nv = float(bv) - float(sv)
        if nv > 0:
            buy_days += 1
        elif nv < 0:
            sell_days += 1
        else:
            flat_days += 1

        bl, sl = row.get('buyVolume'), row.get('sellVolume')
        if _num(bl) and _num(sl) and bl >= 0 and sl >= 0:
            buy_lot += float(bl)
            sell_lot += float(sl)
            saw_row_with_lots = True
        else:
            has_lots = False

    if not saw_row_with_lots:
        has_lots = False

    net_val = buy_val - sell_val if observed else None
    net_lot = (buy_lot - sell_lot) if has_lots and observed else None
    coverage = observed / expected if expected else 0.0
    consistency = buy_days / observed if observed else None

    vwap_buy = buy_val / (100.0 * buy_lot) if has_lots and buy_lot > 0 else None
    vwap_sell = sell_val / (100.0 * sell_lot) if has_lots and sell_lot > 0 else None

    net_cost: float | None = None
    cost_valid = False
    tol = float(rules.get('net_cost_vwap_tolerance', 0.05))
    min_lot_frac = float(rules.get('minimum_net_lot_fraction_of_gross_lot', 0.10))
    if has_lots and net_val and net_val > 0 and net_lot and net_lot > 0:
        gross_lot = buy_lot + sell_lot
        if gross_lot > 0 and abs(net_lot) >= min_lot_frac * gross_lot:
            candidate = net_val / (100.0 * net_lot)
            anchors = [x for x in (vwap_buy, vwap_sell) if x is not None and x > 0]
            if anchors and (1.0 - tol) * min(anchors) <= candidate <= (1.0 + tol) * max(anchors):
                net_cost = round(candidate, 2)
                cost_valid = True

    gross_val = buy_val + sell_val if observed else None
    return {
        'observedSessions': observed,
        'expectedSessions': expected,
        'coverage': round(coverage, 4),
        'netValue': round(net_val, 2) if _num(net_val) else None,
        'netLot': round(net_lot, 2) if _num(net_lot) else None,
        'buyValue': round(buy_val, 2) if observed else None,
        'sellValue': round(sell_val, 2) if observed else None,
        'buyLot': round(buy_lot, 2) if has_lots and observed else None,
        'sellLot': round(sell_lot, 2) if has_lots and observed else None,
        'grossValue': round(gross_val, 2) if _num(gross_val) else None,
        'vwapBuy': round(vwap_buy, 2) if _num(vwap_buy) else None,
        'vwapSell': round(vwap_sell, 2) if _num(vwap_sell) else None,
        'netCost': net_cost,
        'costValid': cost_valid,
        'netBuyDays': buy_days,
        'netSellDays': sell_days,
        'flatDays': flat_days,
        'consistency': round(consistency, 4) if _num(consistency) else None,
    }


def classify_flow_phase(
    flow_windows_idr: Mapping[str, float | int | None],
    obs_sessions: Mapping[str, int] | None = None,
) -> dict[str, str]:
    """Classify broker flow momentum across 3/5/21 sessions cleanly into code & Indonesian label."""
    f3 = flow_windows_idr.get('3')
    f5 = flow_windows_idr.get('5')
    f21 = flow_windows_idr.get('21')
    d3 = max(1, int((obs_sessions or {}).get('3') or 3))
    d5 = max(1, int((obs_sessions or {}).get('5') or 5))
    d21 = max(1, int((obs_sessions or {}).get('21') or 21))
    code = 'UNAVAILABLE'
    if _num(f3) and _num(f5) and _num(f21) and f21 > 0:
        if f3 < 0 and f5 < 0:
            code = 'REVERSING'
        elif (float(f3) / d3) > (float(f21) / d21) and (float(f5) / d5) > (float(f21) / d21):
            code = 'ACCELERATING'
        else:
            code = 'FADING'
    return {'code': code, 'labelId': FLOW_PHASE_LABELS_ID[code]}


def compute_projection_scenarios(
    *,
    avg_cost: float | None,
    net_lot: float | None,
    last_close: float | None,
    atr14: float | None,
    avg_daily_lot: float | None,
    avg_daily_range_ticks: float | None,
    window: int = 21,
    rules: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Compute ATR-capped absorptive projection scenarios (`R1` and `MAX`) in legal IDX ticks.

    Never acts as an automatic BUY instruction; returns `valid=False` and `None` levels
    whenever any validity or market-floor gate fails.
    """
    cfg = rules or DEFAULT_RULES
    flags: list[str] = []

    if not _num(avg_cost) or float(avg_cost) <= 0:
        return {'valid': False, 'flags': ['AVG_COST_UNAVAILABLE'], 'r1': None, 'max': None, 'upsideR1Pct': None, 'upsideMaxPct': None, 'costGapPct': None, 'components': {}}
    if not _num(last_close) or float(last_close) <= 0:
        return {'valid': False, 'flags': ['LAST_CLOSE_UNAVAILABLE'], 'r1': None, 'max': None, 'upsideR1Pct': None, 'upsideMaxPct': None, 'costGapPct': None, 'components': {}}
    if not _num(net_lot) or float(net_lot) <= 0:
        return {'valid': False, 'flags': ['NET_LOT_UNAVAILABLE'], 'r1': None, 'max': None, 'upsideR1Pct': None, 'upsideMaxPct': None, 'costGapPct': None, 'components': {}}

    avg_c = float(avg_cost)
    close_f = float(last_close)
    lot_f = float(net_lot)
    tick = tick_size(close_f)

    base = avg_c * float(cfg.get('base_premium_fraction', 0.05))
    vol_floor = float(cfg.get('atr_premium_multiple', 1.0)) * float(atr14) if _num(atr14) else None
    premium = base if vol_floor is None else max(base, vol_floor)
    premium_source = 'ATR14' if (vol_floor is not None and vol_floor > base) else 'BASE_5PCT'
    if vol_floor is None:
        flags.append('ATR_UNAVAILABLE_PREMIUM_BASE_ONLY')

    max_abs_days = float(cfg.get('max_absorption_days', 20.0))
    absorption_days: float | None = None
    lots_per_papan: float | None = None
    papan: float | None = None
    if _num(avg_daily_lot) and float(avg_daily_lot) > 0:
        absorption_days = lot_f / float(avg_daily_lot)
        if absorption_days > max_abs_days:
            flags.append('ABSORPTION_CAPPED')
            absorption_days = max_abs_days
        ticks_per_day = float(avg_daily_range_ticks) if _num(avg_daily_range_ticks) and float(avg_daily_range_ticks) > 0 else 1.0
        lots_per_papan = float(avg_daily_lot) / ticks_per_day
        if lots_per_papan > 0:
            papan = absorption_days * ticks_per_day
    if papan is None:
        flags.append('PAPAN_TERM_UNAVAILABLE')
        papan = 0.0

    damp = float(cfg.get('papan_damping_r1', 0.5))
    r1_raw = avg_c + premium + damp * papan * tick
    max_raw = avg_c + premium + papan * tick

    if _num(atr14) and float(atr14) > 0:
        atr_f = float(atr14)
        r1_cap = avg_c + float(cfg.get('r1_max_atr_from_net_cost', 2.0)) * atr_f
        max_cap = avg_c + float(cfg.get('max_max_atr_from_net_cost', 3.0)) * atr_f
        if r1_raw > r1_cap:
            flags.append('R1_CAPPED_ATR')
            r1_raw = r1_cap
        if max_raw > max_cap:
            flags.append('MAX_CAPPED_ATR')
            max_raw = max_cap
        if max_raw < r1_raw:
            max_raw = r1_raw

    r1 = round_tick(r1_raw, 'down')
    mx = round_tick(max_raw, 'down')

    if _num(atr14) and float(atr14) > 0:
        atr_f = float(atr14)
        mkt_r1_cap = round_tick(close_f + float(cfg.get('r1_max_atr_from_market', 3.0)) * atr_f, 'down')
        mkt_max_cap = round_tick(close_f + float(cfg.get('max_max_atr_from_market', 5.0)) * atr_f, 'down')
        if r1 > mkt_r1_cap:
            flags.append('R1_CAPPED_MARKET_ATR')
            r1 = mkt_r1_cap
        if mx > mkt_max_cap:
            flags.append('MAX_CAPPED_MARKET_ATR')
            mx = mkt_max_cap
    if mx < r1:
        mx = r1

    valid = True
    if r1 <= close_f:
        flags.append('R1_BELOW_MARKET')
        valid = False
    if mx <= close_f:
        flags.append('MAX_BELOW_MARKET')
        valid = False

    cost_gap = (close_f / avg_c - 1.0) * 100.0 if avg_c else None
    upside_r1 = (r1 / close_f - 1.0) * 100.0 if valid and close_f else None
    upside_max = (mx / close_f - 1.0) * 100.0 if valid and close_f else None

    return {
        'valid': valid,
        'flags': flags,
        'r1': r1 if valid else None,
        'max': mx if valid else None,
        'upsideR1Pct': round(upside_r1, 2) if _num(upside_r1) else None,
        'upsideMaxPct': round(upside_max, 2) if _num(upside_max) else None,
        'costGapPct': round(cost_gap, 2) if _num(cost_gap) else None,
        'components': {
            'avgCost': round(avg_c, 2),
            'premium': round(premium, 2),
            'premiumSource': premium_source,
            'basePremium': round(base, 2),
            'atrFloor': round(vol_floor, 2) if _num(vol_floor) else None,
            'atr14': round(float(atr14), 2) if _num(atr14) else None,
            'netLot': round(lot_f, 2),
            'absorptionDays': round(absorption_days, 2) if _num(absorption_days) else None,
            'lotsPerPapan': round(lots_per_papan, 2) if _num(lots_per_papan) else None,
            'papan': round(papan, 2),
            'tick': tick,
            'papanRupiahR1': round(damp * papan * tick, 2),
            'papanRupiahMax': round(papan * tick, 2),
            'window': window,
        },
    }


def compute_broker_strength(
    rows_by_broker: Mapping[str, Mapping[str, Mapping[str, Any]]],
    broker_meta: Mapping[str, tuple[str | None, str | None]],
    window_sessions: Sequence[str],
    ticker_volume_lot: float | None,
    ticker_value_idr: float | None,
    rules: Mapping[str, Any],
) -> dict[str, Any]:
    min_cov = float(rules.get('minimum_coverage', 0.80))
    tilt_acc = float(rules.get('net_tilt_accumulation_threshold', 0.15))
    tilt_dist = float(rules.get('net_tilt_distribution_threshold', -0.15))

    qualified: list[dict[str, Any]] = []
    for code, date_map in sorted(rows_by_broker.items()):
        agg = _aggregate_window(date_map, window_sessions, rules)
        if not _num(agg['netValue']) or agg['coverage'] < min_cov:
            continue
        gross = agg['grossValue'] or 0.0
        net_ratio = agg['netValue'] / gross if gross > 0 else None
        bname, borig = broker_meta.get(code, (None, None))
        qualified.append({
            'brokerCode': code,
            'brokerName': bname,
            'brokerOrigin': borig,
            **agg,
            'netRatio': round(net_ratio, 4) if _num(net_ratio) else None,
        })

    buyers = sorted((r for r in qualified if r['netValue'] > 0), key=lambda r: -r['netValue'])
    sellers = sorted((r for r in qualified if r['netValue'] < 0), key=lambda r: r['netValue'])

    def bucket(items: list[dict[str, Any]], n: int) -> dict[str, Any]:
        sel = items[:n]
        if not sel:
            return {
                'n': n, 'brokers': [], 'netValue': 0.0, 'netLot': 0.0,
                'percentOfVolume': None, 'percentOfValue': None,
                'label': 'BELUM TERUKUR', 'avgConsistency': None,
            }
        netv = sum(r['netValue'] for r in sel)
        has_lot = all(_num(r.get('netLot')) for r in sel)
        netl = sum(r['netLot'] for r in sel) if has_lot else None
        cons = [r['consistency'] for r in sel if _num(r.get('consistency'))]
        avg_cons = mean(cons) if cons else None
        if netv > 0:
            label = 'AKUMULASI' if (avg_cons or 0) >= 0.55 else 'AKUMULASI RINGAN'
        else:
            label = 'DISTRIBUSI'
        return {
            'n': n,
            'brokers': [
                {
                    'brokerCode': r['brokerCode'],
                    'brokerName': r['brokerName'],
                    'netValue': r['netValue'],
                    'netLot': r['netLot'],
                    'netCost': r['netCost'],
                    'consistency': r['consistency'],
                }
                for r in sel
            ],
            'netValue': round(netv, 2),
            'netLot': round(netl, 2) if _num(netl) else None,
            'percentOfVolume': round(abs(netl) / ticker_volume_lot * 100.0, 2) if _num(netl) and _num(ticker_volume_lot) and ticker_volume_lot > 0 else None,
            'percentOfValue': round(abs(netv) / ticker_value_idr * 100.0, 2) if _num(ticker_value_idr) and ticker_value_idr > 0 else None,
            'label': label,
            'avgConsistency': round(avg_cons, 4) if _num(avg_cons) else None,
        }

    buy_top = {f'top{n}': bucket(buyers, n) for n in (1, 3, 5)}
    sell_top = {f'top{n}': bucket(sellers, n) for n in (1, 3, 5)}
    buy5 = float(buy_top['top5']['netValue'])
    sell5 = abs(float(sell_top['top5']['netValue']))
    denom = buy5 + sell5
    all_pos = sum(float(r['netValue']) for r in buyers)
    all_neg = sum(abs(float(r['netValue'])) for r in sellers)
    all_denom = all_pos + all_neg
    net_imbalance = abs(all_pos - all_neg) / all_denom if all_denom > 0 else 1.0
    incomplete_sides = (
        len(buyers) + len(sellers) <= 1
        or len(buyers) == 0
        or len(sellers) == 0
        or net_imbalance > 0.65
    )
    tilt = (buy5 - sell5) / denom if (denom > 0 and not incomplete_sides) else None

    if tilt is None:
        tilt_id = 'BELUM TERUKUR'
    elif tilt >= tilt_acc:
        tilt_id = 'DOMINAN AKUMULASI'
    elif tilt <= tilt_dist:
        tilt_id = 'DOMINAN DISTRIBUSI'
    else:
        tilt_id = 'BERIMBANG'

    note = None
    if incomplete_sides and denom > 0:
        note = 'Sisi beli/jual pada arsip ini belum berimbang (parsial/terpotong limit); sinkronkan MCP limit=200 untuk Top 5 Tilt penuh.'

    return {
        'window': len(window_sessions),
        'buyers': buy_top,
        'sellers': sell_top,
        'buyerCount': len(buyers),
        'sellerCount': len(sellers),
        'netTilt': round(tilt, 4) if _num(tilt) else None,
        'tiltLabelId': tilt_id,
        'note': note,
    }


def compute_horizon_hit_rate(
    *,
    analyses: Sequence[Mapping[str, Any]],
    bars_by_date: Mapping[str, Mapping[str, Any]],
    horizon: int = 10,
) -> dict[str, Any]:
    """Verify historical projections cleanly over an explicit forward horizon (open != miss)."""
    all_dates = sorted(bars_by_date)
    per: list[dict[str, Any]] = []
    for a in analyses:
        as_of = a.get('as_of')
        if as_of not in bars_by_date:
            per.append({'asOf': as_of, 'status': 'unknown_date'})
            continue
        r1, mx = a.get('targetR1'), a.get('targetMax')
        if not (_num(r1) and _num(mx)):
            per.append({'asOf': as_of, 'status': 'no_target'})
            continue
        fwd = [d for d in all_dates if d > as_of][:horizon]
        if len(fwd) < horizon:
            per.append({'asOf': as_of, 'status': 'open', 'sessionsObserved': len(fwd), 'sessionsNeeded': horizon})
            continue
        highs = [float(bars_by_date[d]['high']) for d in fwd]
        lows = [float(bars_by_date[d]['low']) for d in fwd]
        days_r1 = next((i + 1 for i, h in enumerate(highs) if h >= float(r1)), None)
        days_mx = next((i + 1 for i, h in enumerate(highs) if h >= float(mx)), None)
        entry = a.get('entryClose')
        mfe = (max(highs) / float(entry) - 1.0) * 100.0 if _num(entry) and float(entry) > 0 else None
        mae = (min(lows) / float(entry) - 1.0) * 100.0 if _num(entry) and float(entry) > 0 else None
        per.append({
            'asOf': as_of,
            'status': 'closed',
            'hitR1': days_r1 is not None,
            'hitMax': days_mx is not None,
            'daysToR1': days_r1,
            'daysToMax': days_mx,
            'mfePct': round(mfe, 2) if _num(mfe) else None,
            'maePct': round(mae, 2) if _num(mae) else None,
        })

    closed = [p for p in per if p['status'] == 'closed']
    n = len(closed)
    hit_r1 = sum(1 for p in closed if p['hitR1'])
    hit_mx = sum(1 for p in closed if p['hitMax'])
    maes = [p['maePct'] for p in closed if _num(p.get('maePct'))]
    return {
        'horizon': horizon,
        'sampleSize': n,
        'openRecords': sum(1 for p in per if p['status'] == 'open'),
        'hitR1': hit_r1,
        'hitMax': hit_mx,
        'hitRateR1': round(hit_r1 / n * 100.0, 2) if n else None,
        'hitRateMax': round(hit_mx / n * 100.0, 2) if n else None,
        'medianMaePct': round(sorted(maes)[len(maes) // 2], 2) if maes else None,
        'validationStatus': 'INSUFFICIENT_HISTORY' if n < 30 else 'DESCRIPTIVE_ONLY',
        'records': per,
    }


def _build_insights_id(
    *,
    ticker: str,
    leader: Mapping[str, Any] | None,
    candidate: Mapping[str, Any] | None,
    leader_lot_share: float | None,
    cost_gap_pct: float | None,
    flow_pulse: Mapping[str, Any],
    strength: Mapping[str, Any],
    projection: Mapping[str, Any],
    flags: Sequence[str],
    underwater: bool,
    extended_above_cost: bool,
) -> list[str]:
    insights: list[str] = []
    if leader:
        share_txt = f'{leader_lot_share * 100:.2f}% volume' if _num(leader_lot_share) else 'porsi terukur'
        insights.append(
            f"Akumulator inti {leader['brokerCode']} lolos seluruh gerbang 21 sesi ({share_txt}, konsistensi {(leader.get('consistency') or 0):.0%}, estimasi cost Rp {leader['netCost']:,.0f})."
        )
    elif candidate:
        reason = 'porsi net lot < 1% volume window' if 'LEADER_NOT_MATERIAL' in flags else 'belum memenuhi cakupan/konsistensi/cost 21 sesi'
        insights.append(
            f"Kandidat pembeli terbesar {candidate['brokerCode']} belum lolos menjadi akumulator inti ({reason}); tidak digantikan broker kecil di bawahnya."
        )
    else:
        insights.append(f'Belum terdapat kampanye beli broker yang dominan pada {ticker} dalam jendela 21 sesi.')

    if underwater and cost_gap_pct is not None:
        insights.append(
            f'Harga berada {abs(cost_gap_pct):.1f}% di bawah estimasi net cost akumulator (underwater); tetap butuh konfirmasi struktur agar tidak terjebak value trap.'
        )
    elif extended_above_cost and cost_gap_pct is not None:
        insights.append(
            f'Harga sudah melaju +{cost_gap_pct:.1f}% di atas estimasi net cost akumulator (>12%); disiplin stop & hindari mengejar.'
        )

    phase_code = flow_pulse.get('phase')
    if phase_code == 'REVERSING':
        insights.append('Denyut arus broker 3 & 5 sesi berbalik negatif meski agregat 21 sesi masih positif (waspadai rotasi keluar).')
    elif phase_code == 'ACCELERATING':
        insights.append('Denyut arus broker jangka pendek (3 & 5 sesi) menguat lebih cepat daripada laju rata-rata 21 sesi.')
    elif phase_code == 'FADING':
        insights.append('Laju akumulasi 3 & 5 sesi melambat dibanding rata-rata 21 sesi.')

    if 'TOP1_SELL_EXCEEDS_TOP1_BUY' in flags or strength.get('tiltLabelId') == 'DOMINAN DISTRIBUSI':
        insights.append(f"Tekanan jual agregat Top 1–5 patut diwaspadai (dominasi sisi: {strength.get('tiltLabelId', '—')}).")

    if projection.get('valid'):
        insights.append(
            f"Peta skenario proyeksi ATR-capped berada di Rp {projection['r1']:,} (R1, +{projection['upsideR1Pct']:.1f}%) s.d. Rp {projection['max']:,} (Maks, +{projection['upsideMaxPct']:.1f}%) — bersifat pembanding posisi, bukan sinyal eksekusi."
        )
    return insights


def evaluate_bandar_profile(
    *,
    ticker: str,
    bars: Sequence[Mapping[str, Any]],
    flows: Sequence[Mapping[str, Any]],
    sessions: Sequence[str],
    as_of: str | None = None,
    rules: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Evaluate 21-session broker campaign, Top 1/3/5 dominance, 3/5/21D pulse & scenario map."""
    cfg = rules or load_rules()
    win_len = int(cfg.get('window_sessions', 21))
    min_cov = float(cfg.get('minimum_coverage', 0.80))
    min_cons = float(cfg.get('minimum_net_buy_consistency', 0.55))
    min_share = float(cfg.get('minimum_bandar_share', 0.01))
    max_gap = float(cfg.get('price_above_bandar_cost_gap_pct', 12.0))
    top_rank = int(cfg.get('leader_top_net_buy_rank', 3))
    min_turnover = float(cfg.get('minimum_turnover_idr_window', 1_000_000_000))

    sorted_bars = sorted((b for b in bars if b.get('date') and (not as_of or b['date'] <= as_of)), key=lambda b: b['date'])
    if not sorted_bars:
        return {
            'rulesVersion': cfg['rules_version'],
            'dataAsOf': as_of,
            'status': 'insufficient',
            'campaign': {'window': win_len, 'leader': None, 'leaderCandidate': None, 'topBuyers': [], 'ineligibleReasons': ['Tidak ada bar EOD.']},
            'brokerStrength': None,
            'flowPulse': {'windowsIdr': {'3': None, '5': None, '21': None}, 'phase': 'UNAVAILABLE', 'phaseLabelId': FLOW_PHASE_LABELS_ID['UNAVAILABLE']},
            'positionContext': {'underwater': False, 'extendedAboveCost': False, 'costGapPct': None, 'leaderLotShare': None, 'leaderValueShare': None, 'candidateLotShare': None, 'relativeVolume20': None, 'nearestSupplyReference': None, 'marketScope': 'UNVERIFIED', 'regularMarketOnly': None, 'cohort': None},
            'projection': {'valid': False, 'flags': ['NO_EOD_BARS'], 'r1': None, 'max': None, 'upsideR1Pct': None, 'upsideMaxPct': None, 'components': {}},
            'flags': ['NO_EOD_BARS'],
            'flagDescriptions': ['Data harga EOD tidak tersedia.'],
            'insights': ['Data harga EOD belum tersedia untuk analisis posisi broker.'],
        }

    eff_as_of = as_of or sorted_bars[-1]['date']
    active_sessions = [d for d in sorted(set(sessions)) if d <= eff_as_of]
    win_sessions = active_sessions[-win_len:]
    last_bar = sorted_bars[-1]
    last_close = float(last_bar['close'])
    atr14 = compute_atr14(sorted_bars, 14)

    bars_by_date = {b['date']: b for b in sorted_bars}
    win_bars = [bars_by_date[d] for d in win_sessions if d in bars_by_date]
    win_vols = [float(b['volume']) / 100.0 for b in win_bars if _num(b.get('volume')) and b['volume'] >= 0]
    ticker_vol_lot = sum(win_vols) if len(win_vols) == len(win_bars) and win_vols else None
    avg_daily_lot = mean(win_vols) if win_vols else None
    win_vals = [float(b.get('tradeValue') if b.get('tradeValue') is not None else (b.get('value') or 0.0)) for b in win_bars]
    ticker_val_idr = sum(win_vals) if any(v > 0 for v in win_vals) else None

    tick = tick_size(last_close)
    range_ticks = [(float(b['high']) - float(b['low'])) / tick for b in win_bars if _num(b.get('high')) and _num(b.get('low'))]
    avg_range_ticks = mean(range_ticks) if range_ticks else None

    rows_by_broker: dict[str, dict[str, Mapping[str, Any]]] = defaultdict(dict)
    broker_meta: dict[str, tuple[str | None, str | None]] = {}
    for f in flows:
        d, code = f.get('date'), f.get('brokerCode')
        if not d or not code or d > eff_as_of or f.get('ticker', ticker) != ticker:
            continue
        rows_by_broker[code][d] = f
        if code not in broker_meta or (broker_meta[code][0] is None and f.get('brokerName')):
            broker_meta[code] = (f.get('brokerName'), f.get('brokerOrigin'))

    agg_rows: list[dict[str, Any]] = []
    for code, date_map in sorted(rows_by_broker.items()):
        agg = _aggregate_window(date_map, win_sessions, cfg)
        bname, borig = broker_meta.get(code, (None, None))
        agg_rows.append({'brokerCode': code, 'brokerName': bname, 'brokerOrigin': borig, **agg})

    def is_eligible(r: Mapping[str, Any]) -> bool:
        return bool(
            _num(r.get('netValue')) and r['netValue'] > 0
            and _num(r.get('netLot')) and r['netLot'] > 0
            and r.get('costValid') and r.get('netCost') is not None
            and (r.get('coverage') or 0) >= min_cov
            and (r.get('consistency') or 0) >= min_cons
        )

    top_buyers = sorted((r for r in agg_rows if _num(r.get('netValue')) and r['netValue'] > 0), key=lambda r: -r['netValue'])
    top3_buyers = top_buyers[:top_rank]
    material_top3 = [
        r for r in top3_buyers
        if _num(r.get('netLot')) and _num(ticker_vol_lot) and ticker_vol_lot > 0
        and (r['netLot'] / ticker_vol_lot) >= min_share
    ]
    leader_candidate = next(iter(material_top3 or top3_buyers), None)
    leader = next((r for r in material_top3 if is_eligible(r)), None)
    if leader is not None:
        leader_candidate = leader

    ineligible_reasons: list[str] = []
    if leader is None:
        if not top3_buyers:
            ineligible_reasons.append('Tidak ada broker dengan posisi net beli pada jendela 21 sesi.')
        elif not _num(ticker_vol_lot) or ticker_vol_lot <= 0:
            ineligible_reasons.append('Volume EOD window tidak tersedia untuk menghitung batas materialitas 1%.')
        elif not material_top3:
            ineligible_reasons.append('Top-3 net buyer memiliki porsi < 1% dari volume window (terlalu tipis).')
        else:
            cand = material_top3[0]
            if (cand.get('coverage') or 0) < min_cov:
                ineligible_reasons.append(f"Cakupan sesi {cand['brokerCode']} {cand['coverage']:.0%} < {min_cov:.0%}.")
            elif (cand.get('consistency') or 0) < min_cons:
                ineligible_reasons.append(f"Konsistensi hari beli {cand['brokerCode']} {(cand.get('consistency') or 0):.0%} < {min_cons:.0%}.")
            else:
                ineligible_reasons.append(f"Estimasi net cost {cand['brokerCode']} belum stabil (net lot tipis / di luar rentang VWAP).")

    leader_lot_share = (leader['netLot'] / ticker_vol_lot) if (leader and _num(leader.get('netLot')) and _num(ticker_vol_lot) and ticker_vol_lot > 0) else None
    leader_val_share = (leader['netValue'] / ticker_val_idr) if (leader and _num(leader.get('netValue')) and _num(ticker_val_idr) and ticker_val_idr > 0) else None
    cand_lot_share = (leader_candidate['netLot'] / ticker_vol_lot) if (leader_candidate and _num(leader_candidate.get('netLot')) and _num(ticker_vol_lot) and ticker_vol_lot > 0) else None

    blocker = (
        'NO_CAMPAIGN' if not leader_candidate else
        'WINDOW_VOLUME_UNAVAILABLE' if not ticker_vol_lot else
        'LEADER_NOT_MATERIAL' if cand_lot_share is None or cand_lot_share < min_share else
        'CANDIDATE_FAILED_CAMPAIGN_GATES'
    )

    if leader is None:
        projection: dict[str, Any] = {
            'valid': False, 'flags': [blocker], 'r1': None, 'max': None,
            'upsideR1Pct': None, 'upsideMaxPct': None, 'costGapPct': None, 'components': {},
        }
    else:
        projection = compute_projection_scenarios(
            avg_cost=leader['netCost'],
            net_lot=leader['netLot'],
            last_close=last_close,
            atr14=atr14,
            avg_daily_lot=avg_daily_lot,
            avg_daily_range_ticks=avg_range_ticks,
            window=win_len,
            rules=cfg,
        )

    flags = list(projection.get('flags', []))
    liquidity_ok = bool(_num(ticker_val_idr) and ticker_val_idr >= min_turnover)
    if not liquidity_ok:
        flags.append('LIQUIDITY_BELOW_FLOOR')

    evidence = leader or leader_candidate
    cost_gap = ((last_close / evidence['netCost'] - 1.0) * 100.0) if (evidence and _num(evidence.get('netCost')) and evidence['netCost'] > 0) else None
    underwater = cost_gap is not None and cost_gap < 0.0
    extended_above_cost = cost_gap is not None and cost_gap > max_gap
    net_to_gross_purity: float | None = None
    if evidence and _num(evidence.get('grossValue')) and evidence['grossValue'] > 0 and _num(evidence.get('netValue')):
        net_to_gross_purity = abs(float(evidence['netValue'])) / float(evidence['grossValue'])
        if net_to_gross_purity < float(cfg.get('minimum_net_to_gross_purity', 0.15)):
            flags.append('HIGH_CHURN_LOW_PURITY')
    if underwater:
        flags.append('BANDAR_UNDERWATER')
    if extended_above_cost:
        flags.append('PRICE_ABOVE_BANDAR_COST')

    strength = compute_broker_strength(rows_by_broker, broker_meta, win_sessions, ticker_vol_lot, ticker_val_idr, cfg)
    buy1 = float(strength['buyers']['top1']['netValue'])
    sell1 = abs(float(strength['sellers']['top1']['netValue']))
    if sell1 > buy1:
        flags.append('TOP1_SELL_EXCEEDS_TOP1_BUY')
    flags.append('EXECUTION_EVIDENCE_UNAVAILABLE')

    # 3/5/21D flow pulse for reference broker (leader -> candidate) accepting >=80% window coverage
    flow_windows_idr: dict[str, float | None] = {'3': None, '5': None, '21': None}
    flow_obs: dict[str, int] = {}
    if evidence:
        ev_map = rows_by_broker.get(evidence['brokerCode'], {})
        for n in (3, 5, 21):
            tail = active_sessions[-n:]
            if len(tail) == n:
                agg_n = _aggregate_window(ev_map, tail, cfg)
                if agg_n['coverage'] >= min_cov and agg_n['observedSessions'] > 0:
                    flow_windows_idr[str(n)] = agg_n['netValue']
                    flow_obs[str(n)] = agg_n['observedSessions']
    pulse_meta = classify_flow_phase(flow_windows_idr, flow_obs)

    # Multi-broker recent window strength (sessions where >=10 brokers appear, e.g. daily MCP scans)
    broker_count_by_date: dict[str, int] = defaultdict(int)
    for dmap in rows_by_broker.values():
        for dt in dmap:
            broker_count_by_date[dt] += 1
    multi_dates = [d for d in active_sessions[-10:] if broker_count_by_date.get(d, 0) >= 8]
    recent_strength: dict[str, Any] | None = None
    if multi_dates:
        multi_vols = [float(bars_by_date[d]['volume']) / 100.0 for d in multi_dates if d in bars_by_date and _num(bars_by_date[d].get('volume'))]
        multi_vals = [float(bars_by_date[d].get('tradeValue') if bars_by_date[d].get('tradeValue') is not None else (bars_by_date[d].get('value') or 0.0)) for d in multi_dates if d in bars_by_date]
        recent_strength = compute_broker_strength(
            rows_by_broker,
            broker_meta,
            multi_dates,
            sum(multi_vols) if multi_vols else None,
            sum(multi_vals) if any(v > 0 for v in multi_vals) else None,
            cfg,
        )
    flow_pulse = {
        'referenceBroker': evidence['brokerCode'] if evidence else None,
        'windowsIdr': flow_windows_idr,
        'phase': pulse_meta['code'],
        'phaseLabelId': pulse_meta['labelId'],
    }

    prior_20 = [b for b in sorted_bars[-21:-1] if _num(b.get('volume'))]
    baseline_vol = mean([float(b['volume']) for b in prior_20]) if len(prior_20) == 20 else None
    rel_vol_20 = (float(last_bar['volume']) / baseline_vol) if (baseline_vol and baseline_vol > 0 and _num(last_bar.get('volume'))) else None
    prior_all = sorted_bars[-21:-1]
    supply_levels = sorted({
        float(b['high'])
        for i, b in enumerate(prior_all)
        if 0 < i < len(prior_all) - 1
        and float(b['high']) > max(last_close, float(prior_all[i - 1]['high']), float(prior_all[i + 1]['high']))
    })
    nearest_supply = supply_levels[0] if supply_levels else None

    insights = _build_insights_id(
        ticker=ticker,
        leader=leader,
        candidate=leader_candidate,
        leader_lot_share=leader_lot_share,
        cost_gap_pct=cost_gap,
        flow_pulse=flow_pulse,
        strength=strength,
        projection=projection,
        flags=flags,
        underwater=underwater,
        extended_above_cost=extended_above_cost,
    )
    flag_descriptions = [FLAG_DESCRIPTIONS_ID[f] for f in dict.fromkeys(flags) if f in FLAG_DESCRIPTIONS_ID]

    return {
        'rulesVersion': cfg['rules_version'],
        'dataAsOf': eff_as_of,
        'status': 'ok' if leader else ('no_campaign' if top3_buyers else 'insufficient_window'),
        'campaign': {
            'window': win_len,
            'leader': leader,
            'leaderCandidate': leader_candidate,
            'topBuyers': top3_buyers,
            'ineligibleReasons': ineligible_reasons,
        },
        'brokerStrength': strength,
        'recentMultiBrokerStrength': recent_strength,
        'flowPulse': flow_pulse,
        'positionContext': {
            'underwater': underwater,
            'extendedAboveCost': extended_above_cost,
            'costGapPct': round(cost_gap, 2) if _num(cost_gap) else None,
            'costZone': classify_cost_zone(cost_gap),
            'netToGrossPurity': round(net_to_gross_purity, 4) if _num(net_to_gross_purity) else None,
            'leaderLotShare': round(leader_lot_share, 4) if _num(leader_lot_share) else None,
            'leaderValueShare': round(leader_val_share, 4) if _num(leader_val_share) else None,
            'candidateLotShare': round(cand_lot_share, 4) if _num(cand_lot_share) else None,
            'top1SellToBuyRatio': round(sell1 / buy1, 4) if buy1 > 0 else None,
            'relativeVolume20': round(rel_vol_20, 4) if _num(rel_vol_20) else None,
            'nearestSupplyReference': nearest_supply,
            'marketScope': 'UNVERIFIED',
            'regularMarketOnly': None,
            'cohort': None,
        },
        'projection': projection,
        'flags': list(dict.fromkeys(flags)),
        'flagDescriptions': flag_descriptions,
        'insights': insights,
    }


def summarize_daily_tilt(latest_trades: Sequence[Mapping[str, Any]] | None, rules: Mapping[str, Any] | None = None) -> dict[str, Any]:
    """Compute single-session Top-5 tilt fallback when both buy & sell sides pass net conservation."""
    cfg = rules or DEFAULT_RULES
    rows = latest_trades or []
    buyers = sorted((r for r in rows if _num(r.get('net_value')) and r['net_value'] > 0), key=lambda r: -r['net_value'])
    sellers = sorted((r for r in rows if _num(r.get('net_value')) and r['net_value'] < 0), key=lambda r: r['net_value'])
    all_pos = sum(float(r['net_value']) for r in buyers)
    all_neg = sum(abs(float(r['net_value'])) for r in sellers)
    all_denom = all_pos + all_neg
    imbalance = abs(all_pos - all_neg) / all_denom if all_denom > 0 else 1.0
    buy5 = sum(float(r['net_value']) for r in buyers[:5])
    sell5 = sum(abs(float(r['net_value'])) for r in sellers[:5])
    denom = buy5 + sell5
    incomplete = not buyers or not sellers or imbalance > 0.65
    tilt = (buy5 - sell5) / denom if (denom > 0 and not incomplete) else None
    if tilt is None:
        label = 'BELUM TERUKUR'
    elif tilt >= float(cfg.get('net_tilt_accumulation_threshold', 0.15)):
        label = 'DOMINAN AKUMULASI'
    elif tilt <= float(cfg.get('net_tilt_distribution_threshold', -0.15)):
        label = 'DOMINAN DISTRIBUSI'
    else:
        label = 'BERIMBANG'
    return {
        'topBuy5Rp': round(buy5, 2) if buyers else None,
        'topSell5Rp': round(-sell5, 2) if (sellers and not incomplete) else None,
        'netTilt': round(tilt, 4) if _num(tilt) else None,
        'tiltLabelId': label,
    }


def _fmt_rp_short(val: float | None) -> str:
    if not _num(val):
        return '—'
    v = float(val)
    sgn = '+' if v > 0 else ('−' if v < 0 else '')
    a = abs(v)
    if a >= 1e12:
        return f'{sgn}Rp {a / 1e12:.2f} T'
    if a >= 1e9:
        return f'{sgn}Rp {a / 1e9:.2f} M'
    if a >= 1e6:
        return f'{sgn}Rp {a / 1e6:.0f} jt'
    return f'{sgn}Rp {a:,.0f}'


def evaluate_cross_layer_signals(
    intel_item: Mapping[str, Any],
    radar_row: Mapping[str, Any] | None = None,
    decision_row: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Compute cross-screener 2x confluence, tape/OB divergence, liquidity flags, and deterministic delivery report."""
    ticker = str(intel_item.get('ticker') or (decision_row or {}).get('ticker') or '—')
    status = str(intel_item.get('status') or 'bootstrap')
    camp = intel_item.get('campaign') or {}
    leader = camp.get('leader')
    cand = camp.get('leaderCandidate')
    pulse = intel_item.get('flowPulse') or {}
    phase = str(pulse.get('phase') or 'UNAVAILABLE')
    ctx = intel_item.get('positionContext') or {}
    proj = intel_item.get('projection') or {}

    ob = (radar_row or {}).get('orderBook') or {}
    tf = (radar_row or {}).get('tickFlow') or {}
    fn = (radar_row or {}).get('fundamentals') or {}
    sensing_tag = str((radar_row or {}).get('sensingTag') or intel_item.get('sensingTag') or '')
    sensing_score = (radar_row or {}).get('sensingScore') if radar_row else intel_item.get('sensingScore')

    flags = list(intel_item.get('flags') or [])

    # 1. Cross-screener confluence (Radar Smart Money + Intel Bandar 21D)
    radar_ok = sensing_tag in {'STRONG_EARLY_ACC', 'WATCH_SMART_MONEY'}
    intel_ok = status == 'ok' and phase in {'ACCELERATING', 'FADING'}
    if radar_ok and intel_ok:
        tier = 'STRONG' if (sensing_tag == 'STRONG_EARLY_ACC' and phase == 'ACCELERATING') else 'WATCH'
        confluence = {
            'valid': True,
            'tier': tier,
            'label': 'Konfluensi Kuat (Radar + Intel 21D)' if tier == 'STRONG' else 'Konfluensi Pantau (Radar + Intel 21D)',
            'radarTag': sensing_tag,
            'intelPhase': phase,
        }
    else:
        confluence = {
            'valid': False,
            'tier': 'NONE',
            'label': None,
            'radarTag': sensing_tag or None,
            'intelPhase': phase,
        }

    # 2. Flow vs Tape/OrderBook divergence & Liquidity/Spread check
    tick_pct = tf.get('foreignNetPct')
    obi5 = ob.get('obi5')
    spread_bps = ob.get('spreadBps')
    if (status == 'ok' or phase == 'ACCELERATING') and (
        (_num(tick_pct) and float(tick_pct) <= -5.0)
        or (_num(obi5) and float(obi5) <= -0.10)
    ):
        if 'FLOW_TAPE_DIVERGENCE' not in flags:
            flags.append('FLOW_TAPE_DIVERGENCE')
    if _num(spread_bps) and float(spread_bps) > 60.0 and 'LIQUIDITY_SLIPPAGE_HIGH' not in flags:
        flags.append('LIQUIDITY_SLIPPAGE_HIGH')

    # 3. Deterministic Delivery Report (zero hallucination)
    rating = (decision_row or {}).get('rating') or intel_item.get('decisionRating')
    action = (decision_row or {}).get('decision') or intel_item.get('decisionAction')
    cost_zone = ctx.get('costZone')
    purity = ctx.get('netToGrossPurity')

    bull_facts: list[str] = []
    if leader:
        lot_pct = f" ({float(ctx['leaderLotShare']) * 100:.1f}% vol)" if _num(ctx.get('leaderLotShare')) else ''
        purity_txt = f", kemurnian net/gross {float(purity) * 100:.0f}%" if _num(purity) else ''
        bull_facts.append(f"Akumulator inti {leader['brokerCode']}{lot_pct}: {_fmt_rp_short(leader.get('netValue'))}, modal est. {round(leader['netCost']):,}{purity_txt}.".replace(',', '.'))
    elif cand:
        bull_facts.append(f"Kandidat pembeli {cand['brokerCode']} tercatat, namun belum lolos semua gate 21 sesi.")
    if confluence['valid']:
        bull_facts.append(f"{confluence['label']} (Sensing {sensing_score}/100 · Denyut {FLOW_PHASE_LABELS_ID.get(phase, phase)}).")
    if phase == 'ACCELERATING':
        bull_facts.append(f"Denyut arus 3/5/21D meningkat ({_fmt_rp_short((pulse.get('windowsIdr') or {}).get('5'))} dalam 5 sesi).")
    if _num(obi5) and float(obi5) >= 0.05:
        bull_facts.append(f"Order Book mendukung: OBI5 +{float(obi5) * 100:.0f}%.")
    if _num(fn.get('altmanZ')) and float(fn['altmanZ']) >= 2.99:
        bull_facts.append(f"Neraca kuat: Altman Z {float(fn['altmanZ']):.2f} ({fn.get('altmanZona') or 'aman'}).")
    if not bull_facts:
        bull_facts.append('Belum ada bukti akumulasi multi-sesi atau dukungan microstructure yang kuat.')

    bear_risks: list[str] = []
    if status == 'bootstrap':
        bear_risks.append(f"Data masih bootstrap ({intel_item.get('observedFlowSessions') or 0}/21 sesi) — belum cukup untuk tren 21D.")
    if (decision_row or {}).get('whyNotBuyNow'):
        bear_risks.append(f"Decision v1 ({action or rating}): {decision_row['whyNotBuyNow']}")
    if 'FLOW_TAPE_DIVERGENCE' in flags:
        bear_risks.append('Divergensi Flow vs Tape/OB: broksum 21D beli, tetapi Tick Asing/Order Book sedang menunjukkan tekanan jual.')
    if 'HIGH_CHURN_LOW_PURITY' in flags and _num(purity):
        bear_risks.append(f"Kemurnian akumulasi rendah ({float(purity) * 100:.1f}% net/gross) — indikasi aktivitas tek-tok/churning.")
    if 'LIQUIDITY_SLIPPAGE_HIGH' in flags and _num(spread_bps):
        bear_risks.append(f"Spread Order Book lebar ({float(spread_bps):.0f} bps) — rawan slippage saat eksekusi.")
    if ctx.get('extendedAboveCost') and _num(ctx.get('costGapPct')):
        bear_risks.append(f"Harga sudah +{float(ctx['costGapPct']):.1f}% di atas modal bandar (EXTENDED) — rawan profit taking.")
    if ctx.get('underwater') and _num(ctx.get('costGapPct')):
        bear_risks.append(f"Posisi bandar underwater ({float(ctx['costGapPct']):.1f}%) — tunggu konfirmasi reversal beli.")
    if phase == 'REVERSING':
        bear_risks.append('Arus 3/5 sesi berbalik arah (REVERSING).')
    if not bear_risks:
        bear_risks.append('Tetap patuhi batas risiko, ukuran posisi, dan Stop Loss.')

    checklist: list[str] = []
    for req in ((decision_row or {}).get('requiredConfirmation') or [])[:3]:
        checklist.append(str(req))
    if proj.get('valid') and proj.get('r1') is not None:
        checklist.append(f"Skenario absorpsi R1 {proj['r1']:,} (bukan TP wajib — tetap ikuti Decision v1).".replace(',', '.'))
    if not checklist:
        checklist.append('Tunggu pembaruan EOD & konfirmasi struktur harga sebelum entry.')

    inv_list = (decision_row or {}).get('invalidationConditions') or []
    invalidation_rule = str(inv_list[0]) if inv_list else 'Batal bila terjadi distribusi bersih beruntun atau close menembus support terdekat.'

    if status == 'bootstrap':
        verdict_line = f'{ticker}: Fase bootstrap — pantau awal saja hingga histori broker 21 sesi lengkap.'
    elif confluence['valid'] and action in {'BUY_SETUP', 'WATCHLIST_ACTIVE'}:
        verdict_line = f"{ticker}: {confluence['label']} · {action} (Rating {rating or '—'}) dengan akumulator {leader['brokerCode']} ({cost_zone or 'terpantau'})."
    elif 'FLOW_TAPE_DIVERGENCE' in flags:
        verdict_line = f"{ticker}: Waspada divergensi — broksum 21D positif tetapi Order Book/Tick Asing menekan; tahan agresivitas ({action or 'pantau'})."
    else:
        verdict_line = f"{ticker}: Decision {action or 'pantau'} (Rating {rating or '—'}) · fase arus {FLOW_PHASE_LABELS_ID.get(phase, phase)}."

    flag_descriptions = [FLAG_DESCRIPTIONS_ID[f] for f in dict.fromkeys(flags) if f in FLAG_DESCRIPTIONS_ID]

    return {
        'flags': list(dict.fromkeys(flags)),
        'flagDescriptions': flag_descriptions,
        'confluence2x': confluence,
        'reportSummary': {
            'verdictOneLiner': verdict_line,
            'bullFacts': bull_facts[:4],
            'bearRisks': bear_risks[:4],
            'executionChecklist': checklist[:4],
            'invalidationRule': invalidation_rule,
            'provenance': {
                'eodDate': intel_item.get('dataAsOf') or (decision_row or {}).get('data_as_of'),
                'orderbookDate': ob.get('tradeDate'),
                'fundamentalsDate': (fn.get('fetchedAt') or '')[:10] or None,
            },
        },
    }
