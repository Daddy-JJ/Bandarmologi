"""Build validated static Intel Bandar snapshot (data/bandar_intel.json)."""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = Path(__file__).resolve().parent
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

from ai_brief_engine import build_intel_item_ai_brief, build_radar_ai_brief  # noqa: E402
from bandar_contract import validate_bandar_intel  # noqa: E402
from bandar_engine import (  # noqa: E402
    FLOW_PHASE_LABELS_ID,
    evaluate_bandar_profile,
    evaluate_cross_layer_signals,
    load_rules,
    summarize_daily_tilt,
)
from decision_inputs import _origin_from_broker_type, load_inputs  # noqa: E402
from screener_presets import PRESET_CATALOG, evaluate_item_presets  # noqa: E402


def _read_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    return json.loads(path.read_text(encoding='utf-8'))


def _merge_full_mcp_flows(
    ticker: str,
    base_flows: list[dict[str, Any]],
    tstore: dict[str, Any],
    snapshot: str | None,
    broker_names: dict[str, str | None],
) -> list[dict[str, Any]]:
    """Combine archived flows with all daily MCP brokerTrades rows for complete Top-1/3/5 coverage."""
    by_key: dict[tuple[str, str], dict[str, Any]] = {
        (f['date'], f['brokerCode']): f
        for f in base_flows
        if f.get('date') and f.get('brokerCode')
    }
    for d, rows in (tstore.get('brokerTrades') or {}).items():
        if not d or (snapshot and d > snapshot) or not isinstance(rows, list):
            continue
        for r in rows:
            code = r.get('broker_code')
            if not code or (d, code) in by_key:
                continue
            buy, sell, net = r.get('buy_value'), r.get('sell_value'), r.get('net_value')
            if buy is None or sell is None or net is None or abs((buy - sell) - net) > 1:
                continue
            bl, sl, nl = r.get('buy_lot'), r.get('sell_lot'), r.get('net_lot')
            by_key[(d, code)] = {
                'ticker': ticker,
                'date': d,
                'brokerCode': code,
                'brokerName': broker_names.get(code),
                'brokerOrigin': _origin_from_broker_type(r.get('broker_type')),
                'buyValue': buy,
                'sellValue': sell,
                'netValue': net,
                'buyVolume': bl,
                'sellVolume': sl,
                'netVolume': nl if nl is not None else (None if bl is None or sl is None else bl - sl),
            }
    return sorted(by_key.values(), key=lambda x: (x['date'], x['brokerCode']))


def _compact_strength(strength: dict[str, Any] | None) -> dict[str, Any] | None:
    if not strength:
        return None
    def slim_side(side: dict[str, Any]) -> dict[str, Any]:
        return {
            k: {
                'n': b['n'],
                'netValue': b['netValue'],
                'netLot': b['netLot'],
                'percentOfVolume': b['percentOfVolume'],
                'percentOfValue': b['percentOfValue'],
                'label': b['label'],
                'avgConsistency': b['avgConsistency'],
                'brokers': b['brokers'][:3] if k != 'top5' else b['brokers'][:5],
            }
            for k, b in side.items()
        }
    return {
        'window': strength['window'],
        'buyers': slim_side(strength['buyers']),
        'sellers': slim_side(strength['sellers']),
        'buyerCount': strength['buyerCount'],
        'sellerCount': strength['sellerCount'],
        'netTilt': strength['netTilt'],
        'tiltLabelId': strength['tiltLabelId'],
        'note': strength.get('note'),
    }


def build_bandar_intel(
    *,
    raw_dir: Path = ROOT / 'data' / 'raw',
    decisions_path: Path = ROOT / 'data' / 'decisions.json',
    radar_path: Path = ROOT / 'data' / 'radar.json',
    out_path: Path | None = ROOT / 'data' / 'bandar_intel.json',
) -> dict[str, Any]:
    rules = load_rules()
    now_iso = datetime.now(timezone(timedelta(hours=7))).isoformat(timespec='seconds')
    universe = _read_json(raw_dir / 'lq45_universe.json', {'lq45': [], 'core15': []})
    mcp_store = _read_json(raw_dir / 'mcp_store.json', {'sources': {}, 'tickers': {}})
    calendar = _read_json(raw_dir / 'calendar_data.json', {'pairs': []})
    conglomerates_cfg = _read_json(raw_dir / 'conglomerates.json', {'groups': []})
    decisions_payload = _read_json(decisions_path, {'dataAsOf': None, 'decisions': []})
    radar_payload = _read_json(radar_path, {'dataAsOf': None, 'candidates': []})

    grup_by_ticker = {t: g['name'] for g in (conglomerates_cfg.get('groups') or []) for t in (g.get('tickers') or [])}
    ihsg_list = sorted((mcp_store.get('ihsg') or []), key=lambda r: r.get('date') or '')
    ihsg_ret_20d = None
    if len(ihsg_list) >= 21 and ihsg_list[-1].get('close') and ihsg_list[-21].get('close'):
        ihsg_ret_20d = ((ihsg_list[-1]['close'] / ihsg_list[-21]['close']) - 1.0) * 100.0

    broker_names = {p['broker']: p.get('bname') for p in (calendar.get('pairs') or []) if p.get('broker')}
    lq45_set = set(universe.get('lq45') or [])
    core_set = set(universe.get('core15') or [])
    dec_by_ticker = {d['ticker']: d for d in (decisions_payload.get('decisions') or []) if d.get('ticker')}
    radar_by_ticker = {c['ticker']: c for c in (radar_payload.get('candidates') or []) if c.get('ticker')}
    mcp_tickers = mcp_store.get('tickers') or {}
    mcp_sources = mcp_store.get('sources') or {}
    snapshot = mcp_sources.get('eodDate') or decisions_payload.get('dataAsOf') or radar_payload.get('dataAsOf')

    input_items = {item['ticker']: item for item in load_inputs(raw_dir)}
    all_tickers = sorted(set(input_items) | set(radar_by_ticker) | lq45_set | core_set)

    items: list[dict[str, Any]] = []
    for ticker in all_tickers:
        dref = dec_by_ticker.get(ticker)
        rref = radar_by_ticker.get(ticker)
        tstore = mcp_tickers.get(ticker) or {}
        inp = input_items.get(ticker)

        if inp is not None:
            merged_flows = _merge_full_mcp_flows(ticker, inp['flows'], tstore, inp['as_of'], broker_names)
            profile = evaluate_bandar_profile(
                ticker=ticker,
                bars=inp['bars'],
                flows=merged_flows,
                sessions=inp['sessions'],
                as_of=inp['as_of'],
                rules=rules,
            )
            last_close = inp['bars'][-1]['close'] if inp['bars'] else (rref.get('close') if rref else None)
            flow_sessions_obs = len({f['date'] for f in merged_flows})
            if profile['campaign']['leader'] is None and not profile['campaign']['topBuyers']:
                # Supplement single-day Top-5 tilt when only partial latest MCP trades exist
                trades_map = tstore.get('brokerTrades') or {}
                latest_td = max(trades_map) if trades_map else None
                daily_tilt = summarize_daily_tilt(trades_map.get(latest_td) if latest_td else None, rules)
            else:
                daily_tilt = None
            item = {
                'ticker': ticker,
                'inLq45': ticker in lq45_set,
                'inCore15': ticker in core_set,
                'isRadarDynamic': ticker not in lq45_set and ticker not in core_set,
                'dataAsOf': profile['dataAsOf'],
                'lastClose': last_close,
                'observedFlowSessions': flow_sessions_obs,
                'decisionRating': dref.get('rating') if dref else None,
                'decisionAction': dref.get('decision') if dref else None,
                'sensingTag': rref.get('sensingTag') if rref else None,
                'sensingScore': rref.get('sensingScore') if rref else None,
                'status': profile['status'],
                'campaign': profile['campaign'],
                'brokerStrength': _compact_strength(profile['brokerStrength']),
                'recentStrength': _compact_strength(profile.get('recentMultiBrokerStrength')),
                'dailyFallbackTilt': daily_tilt,
                'flowPulse': profile['flowPulse'],
                'positionContext': profile['positionContext'],
                'projection': profile['projection'],
                'flags': profile['flags'],
                'flagDescriptions': profile['flagDescriptions'],
                'insights': profile['insights'],
            }
        else:
            trades_map = tstore.get('brokerTrades') or {}
            latest_td = max(trades_map) if trades_map else None
            daily_tilt = summarize_daily_tilt(trades_map.get(latest_td) if latest_td else None, rules)
            boot_obs = (rref or {}).get('bootstrapStatus', {}).get('observedFlowSessions', len(trades_map))
            last_close = rref.get('close') if rref else None
            item = {
                'ticker': ticker,
                'inLq45': ticker in lq45_set,
                'inCore15': ticker in core_set,
                'isRadarDynamic': ticker not in lq45_set and ticker not in core_set,
                'dataAsOf': (rref or {}).get('tradeDate') or snapshot,
                'lastClose': last_close,
                'observedFlowSessions': boot_obs,
                'decisionRating': dref.get('rating') if dref else None,
                'decisionAction': dref.get('decision') if dref else None,
                'sensingTag': rref.get('sensingTag') if rref else None,
                'sensingScore': rref.get('sensingScore') if rref else None,
                'status': 'bootstrap',
                'campaign': {
                    'window': int(rules['window_sessions']),
                    'leader': None,
                    'leaderCandidate': None,
                    'topBuyers': [],
                    'ineligibleReasons': [f'Baru tersedia {boot_obs}/21 sesi histori broker flow (butuh ≥80% cakupan).'],
                },
                'brokerStrength': None,
                'recentStrength': None,
                'dailyFallbackTilt': daily_tilt,
                'flowPulse': {'referenceBroker': None, 'windowsIdr': {'3': None, '5': None, '21': None}, 'phase': 'UNAVAILABLE', 'phaseLabelId': FLOW_PHASE_LABELS_ID['UNAVAILABLE']},
                'positionContext': {'underwater': False, 'extendedAboveCost': False, 'costGapPct': None, 'costZone': None, 'netToGrossPurity': None, 'leaderLotShare': None, 'leaderValueShare': None, 'candidateLotShare': None, 'top1SellToBuyRatio': None, 'relativeVolume20': None, 'nearestSupplyReference': None, 'marketScope': 'UNVERIFIED', 'regularMarketOnly': None, 'cohort': None},
                'projection': {'valid': False, 'flags': ['INSUFFICIENT_WINDOW'], 'r1': None, 'max': None, 'upsideR1Pct': None, 'upsideMaxPct': None, 'costGapPct': None, 'components': {}},
                'flags': ['INSUFFICIENT_WINDOW'],
                'flagDescriptions': [f'Baru {boot_obs} sesi broker flow terkumpul; butuh minimal 17/21 sesi untuk kampanye 21 hari.'],
                'insights': [f'{ticker} sedang dalam fase bootstrap histori ({boot_obs}/21 sesi). Pantau konfirmasi Tilt harian sementara menunggu kelengkapan kalender broker.'],
            }
        cross = evaluate_cross_layer_signals(item, radar_row=rref, decision_row=dref)
        item['flags'] = cross['flags']
        item['flagDescriptions'] = cross['flagDescriptions']
        item['confluence2x'] = cross['confluence2x']
        item['reportSummary'] = cross['reportSummary']
        t_prices = sorted((tstore.get('prices') or []), key=lambda p: p.get('date') or '')
        t_ret_20d = None
        if len(t_prices) >= 21 and t_prices[-1].get('close') and t_prices[-21].get('close'):
            t_ret_20d = ((t_prices[-1]['close'] / t_prices[-21]['close']) - 1.0) * 100.0
        preset_res = evaluate_item_presets(
            item=item,
            radar_row=rref,
            ihsg_ret_20d=ihsg_ret_20d,
            ticker_ret_20d=t_ret_20d,
            grup_name=grup_by_ticker.get(ticker),
        )
        item['presets'] = preset_res['presets']
        item['grup'] = preset_res['grup']
        item['watchlistCard'] = preset_res['watchlistCard']
        item['aiBrief'] = build_intel_item_ai_brief(item, radar_row=rref, decision_row=dref)
        items.append(item)

    items.sort(
        key=lambda x: (
            bool(x['confluence2x'].get('valid')),
            bool(x['campaign']['leader']),
            bool(x['projection']['valid']),
            x['flowPulse']['phase'] == 'ACCELERATING',
            bool(x['inCore15']),
            x['positionContext'].get('leaderLotShare') or -1,
            x.get('sensingScore') or -1,
        ),
        reverse=True,
    )

    def effective_tilt(row: dict[str, Any]) -> str:
        rs = row.get('recentStrength')
        if rs and rs.get('tiltLabelId') != 'BELUM TERUKUR':
            return rs['tiltLabelId']
        bs = row.get('brokerStrength')
        if bs and bs.get('tiltLabelId') != 'BELUM TERUKUR':
            return bs['tiltLabelId']
        fb = row.get('dailyFallbackTilt')
        return fb.get('tiltLabelId') if fb else 'BELUM TERUKUR'

    summary = {
        'totalTracked': len(items),
        'windowEvaluatedCount': sum(1 for x in items if x['status'] in ('ok', 'no_campaign')),
        'validLeaderCount': sum(1 for x in items if x['campaign']['leader'] is not None),
        'candidateOnlyCount': sum(1 for x in items if x['campaign']['leader'] is None and x['campaign']['leaderCandidate'] is not None),
        'bootstrapCount': sum(1 for x in items if x['status'] in ('bootstrap', 'insufficient_window')),
        'acceleratingCount': sum(1 for x in items if x['flowPulse']['phase'] == 'ACCELERATING'),
        'reversingCount': sum(1 for x in items if x['flowPulse']['phase'] == 'REVERSING'),
        'dominantAccCount': sum(1 for x in items if effective_tilt(x) == 'DOMINAN AKUMULASI'),
        'dominantDistCount': sum(1 for x in items if effective_tilt(x) == 'DOMINAN DISTRIBUSI'),
        'underwaterCount': sum(1 for x in items if x['positionContext'].get('underwater')),
        'projectionValidCount': sum(1 for x in items if x['projection'].get('valid')),
        'confluence2xCount': sum(1 for x in items if x['confluence2x'].get('valid')),
        'highPurityLeaderCount': sum(1 for x in items if x['campaign']['leader'] is not None and (x['positionContext'].get('netToGrossPurity') or 0) >= 0.15),
    }

    payload = {
        'schemaVersion': '1.0.0',
        'rulesVersion': rules['rules_version'],
        'generatedAt': now_iso,
        'dataAsOf': snapshot,
        'sources': mcp_sources,
        'screenerDefinitions': {
            'radarSmartMoney': 'Radar Smart Money mendeteksi akumulasi dini lintas 67+ emiten LQ45 & dinamis menggunakan skor Sensing 0–100 (aliran asing harian, Order Book OBI5, Tick OFI, dan kesehatan neraca Altman Z).',
            'intelBandar': 'Intel Bandar memvalidasi konsistensi & kekuatan akumulator inti selama 21 sesi bursa (porsi >=1% volume, cakupan >=80%, konsistensi beli >=55%, kemurnian net-to-gross, denyut 3/5/21D, serta posisi harga vs estimasi modal).',
            'confluence2x': 'Konfluensi 2x menandai emiten yang lolos Radar Smart Money (Akumulasi Kuat / Pantau Smart Money) sekaligus memiliki Akumulator Inti Valid 21D dengan denyut arus Accelerating/Fading di Intel Bandar.',
        },
        'guardrail': 'Broker summary adalah aktivitas perantara, bukan kepemilikan. Proyeksi R1/Maks & Tilt Top 5 adalah skenario/pembanding posisi — bukan sinyal beli otomatis atau pengganti Stop Loss Decision Engine.',
        'summary': summary,
        'presetCatalog': PRESET_CATALOG,
        'marketAiBrief': build_radar_ai_brief(radar_payload, intel_items=items),
        'items': items,
    }
    validate_bandar_intel(payload)

    if out_path is not None:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = out_path.with_suffix('.tmp')
        tmp.write_text(json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(',', ':')) + '\n', encoding='utf-8')
        tmp.replace(out_path)
    return payload


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'data' / 'bandar_intel.json')
    args = parser.parse_args()
    payload = build_bandar_intel(out_path=args.output)
    s = payload['summary']
    print(
        f"Validated Intel Bandar ({s['totalTracked']} emiten: AkumulatorValid={s['validLeaderCount']}, "
        f"ProyeksiValid={s['projectionValidCount']}, Accelerating={s['acceleratingCount']}, "
        f"Reversing={s['reversingCount']}, Underwater={s['underwaterCount']}) -> {args.output}"
    )


if __name__ == '__main__':
    main()
