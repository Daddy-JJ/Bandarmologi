"""Deterministic Screener Presets (4 Categories) & Watchlist 3/3 Card Evaluator."""
from __future__ import annotations

from math import isfinite
from typing import Any, Mapping

PRESET_CATALOG: list[dict[str, str]] = [
    # 1. Signature
    {'id': 'confluence_2x', 'category': 'signature', 'label': 'Confluence 2x (Smart + Intel)', 'desc': 'Lolos Smart Money Radar DAN memiliki Akumulator Inti 21D terkonfirmasi.'},
    {'id': 'quiet_accumulation', 'category': 'signature', 'label': 'Silent Accumulation', 'desc': 'Akumulasi bertahap saat perubahan harga harian relatif tenang (-2% s.d +3%).'},
    {'id': 'intensity_accumulation', 'category': 'signature', 'label': 'Intense Buying Strength', 'desc': 'Dominan Akumulasi dengan rasio net buyer kuat atau OBI5 positif tinggi.'},
    {'id': 'waspada', 'category': 'signature', 'label': 'Waspada / Distribusi', 'desc': 'Arus berbalik/distribusi aktif atau tekanan jual asing signifikan.'},
    # 2. Retail Flow (Proxy Domestik/Ritel)
    {'id': 'retail_sell_foreign_buy', 'category': 'retail', 'label': 'Domestik Jual · Asing Serap', 'desc': 'Asing net beli sementara pihak lawan/domestik melepas bersih.'},
    {'id': 'retail_accumulation', 'category': 'retail', 'label': 'Domestik Akumulasi', 'desc': 'Net beli domestik saat Asing keluar bersih (periksa struktur harga agar tidak jebakan).'},
    {'id': 'retail_distribution', 'category': 'retail', 'label': 'Domestik Distribusi', 'desc': 'Tekanan jual domestik/ritel bersamaan dengan serapan beli asing/kuat.'},
    {'id': 'below_retail_avg_buy', 'category': 'retail', 'label': 'Harga Dekat/Bawah Modal', 'desc': 'Harga berada di zona Diskon atau Ideal dekat rata-rata modal akumulasi.'},
    # 3. Foreign Flow
    {'id': 'foreign_accumulation', 'category': 'foreign', 'label': 'Foreign Accumulation', 'desc': 'Asing net beli positif 1D/5D atau mendominasi sisi buyer.'},
    {'id': 'foreign_distribution', 'category': 'foreign', 'label': 'Foreign Distribution', 'desc': 'Asing net jual bersih material dalam 1D/5D.'},
    {'id': 'foreign_buying_dip', 'category': 'foreign', 'label': 'Foreign Buying the Dip', 'desc': 'Asing net beli saat perubahan harga harian masih negatif.'},
    {'id': 'below_foreign_avg_buy', 'category': 'foreign', 'label': 'Below Foreign Avg Buy', 'desc': 'Harga masih dekat/di bawah modal broker asing pemimpin 21D.'},
    # 4. Bandarmology
    {'id': 'owner_anchor_acc', 'category': 'bandarmology', 'label': 'Anchor Broker Akumulasi 21D', 'desc': 'Leader 21D valid dengan denyut ACCELERATING/FADING.'},
    {'id': 'owner_anchor_dist', 'category': 'bandarmology', 'label': 'Anchor Broker Distribusi/Reversing', 'desc': 'Dominan Distribusi atau denyut REVERSING pada jendela 21D.'},
    {'id': 'conglomerate_play', 'category': 'bandarmology', 'label': 'Saham Grup Konglomerasi', 'desc': 'Tergabung dalam salah satu kelompok konglomerasi utama BEI.'},
    {'id': 'ownership_5pct_change', 'category': 'bandarmology', 'label': 'Perubahan Pemegang ≥5% (Opsional)', 'desc': 'Memerlukan sinkronisasi registry KSEI ≥5% (saat ini unavailable/opsional).'},
]


def _num(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and isfinite(x)


def evaluate_item_presets(
    *,
    item: Mapping[str, Any],
    radar_row: Mapping[str, Any] | None,
    ihsg_ret_20d: float | None,
    ticker_ret_20d: float | None,
    grup_name: str | None,
) -> dict[str, Any]:
    """Compute matched presets & Watchlist 3/3 card fields deterministically from real item schema."""
    presets: list[str] = []
    rad = radar_row or {}
    camp = item.get('campaign') or {}
    leader = camp.get('leader') or camp.get('leaderCandidate') or {}
    has_valid_leader = camp.get('leader') is not None
    pos = item.get('positionContext') or {}
    flow_phase = (item.get('flowPulse') or {}).get('phase') or ''
    confluence = bool((item.get('confluence2x') or {}).get('valid'))

    # Resolve strength / tilt cleanly across real fields
    rs = item.get('recentStrength') or {}
    bs = item.get('brokerStrength') or {}
    fb_tilt = item.get('dailyFallbackTilt') or {}
    tilt_id = next(
        (x.get('tiltLabelId') for x in (rs, bs, fb_tilt) if x.get('tiltLabelId') and x.get('tiltLabelId') != 'BELUM TERUKUR'),
        'BELUM TERUKUR',
    )
    tilt_strength = next(
        (
            x.get('netTilt') if _num(x.get('netTilt')) else x.get('strengthRatio')
            for x in (rs, bs, fb_tilt)
            if _num(x.get('netTilt')) or _num(x.get('strengthRatio'))
        ),
        None,
    )

    sensing_tag = item.get('sensingTag') or rad.get('sensingTag') or ''
    chg_1d = rad.get('changePct')
    fn_1d = rad.get('foreignNet1d')
    fn_5d = rad.get('foreignNet5d')
    obi5 = (rad.get('orderBook') or {}).get('obi5')
    local_tick_pct = (rad.get('tickFlow') or {}).get('localNetPct')
    leader_orig = leader.get('brokerOrigin')
    leader_cons = leader.get('consistency')
    gap_pct = pos.get('costGapPct')
    zone = pos.get('costZone') or ''

    is_smart = sensing_tag in ('WATCH_SMART_MONEY', 'STRONG_EARLY_ACC') or item.get('decisionRating') in ('A', 'B')
    is_intel_acc = (has_valid_leader and flow_phase in ('ACCELERATING', 'FADING')) or tilt_id == 'DOMINAN AKUMULASI'
    is_dist = tilt_id == 'DOMINAN DISTRIBUSI' or flow_phase == 'REVERSING' or sensing_tag == 'DISTRIBUTION_ALERT'

    # 1. Signature
    if confluence or (is_smart and has_valid_leader and flow_phase in ('ACCELERATING', 'FADING')):
        presets.append('confluence_2x')
    if is_intel_acc and (_num(chg_1d) and -2.0 <= chg_1d <= 3.0):
        presets.append('quiet_accumulation')
    if tilt_id == 'DOMINAN AKUMULASI' and ((_num(tilt_strength) and tilt_strength >= 0.45) or (_num(obi5) and obi5 >= 0.35)):
        presets.append('intensity_accumulation')
    if is_dist or (_num(fn_1d) and fn_1d <= -20e9):
        presets.append('waspada')

    # 2. Retail / Domestic Flow
    if _num(fn_1d) and fn_1d > 5e9:
        presets.append('retail_sell_foreign_buy')
    if (_num(local_tick_pct) and local_tick_pct <= -5.0) or (_num(fn_1d) and fn_1d > 5e9 and _num(fn_5d) and fn_5d > 15e9):
        presets.append('retail_distribution')
    if _num(fn_1d) and fn_1d < -5e9:
        presets.append('retail_accumulation')
    if zone in ('DISKON_UNDERWATER', 'IDEAL_NEAR_COST'):
        presets.append('below_retail_avg_buy')

    # 3. Foreign Flow
    if (_num(fn_1d) and fn_1d > 5e9) or (_num(fn_5d) and fn_5d > 15e9):
        presets.append('foreign_accumulation')
    if (_num(fn_1d) and fn_1d < -10e9) or (_num(fn_5d) and fn_5d < -25e9):
        presets.append('foreign_distribution')
    if _num(fn_1d) and fn_1d > 2e9 and _num(chg_1d) and chg_1d < 0:
        presets.append('foreign_buying_dip')
    if leader_orig == 'foreign' and _num(gap_pct) and gap_pct <= 2.0:
        presets.append('below_foreign_avg_buy')

    # 4. Bandarmology
    if has_valid_leader and (_num(leader_cons) and leader_cons >= 0.55) and flow_phase in ('ACCELERATING', 'FADING'):
        presets.append('owner_anchor_acc')
    if is_dist:
        presets.append('owner_anchor_dist')
    if grup_name:
        presets.append('conglomerate_play')

    # Watchlist 3/3 card evaluation
    c1 = (_num(fn_1d) and fn_1d > 0) or is_intel_acc
    c2 = bool(is_smart or (has_valid_leader and tilt_id == 'DOMINAN AKUMULASI'))
    rel_vs_ihsg = (
        round(float(ticker_ret_20d) - float(ihsg_ret_20d), 1)
        if _num(ticker_ret_20d) and _num(ihsg_ret_20d)
        else None
    )
    c3 = (rel_vs_ihsg is not None and rel_vs_ihsg > 0) or zone in ('IDEAL_NEAR_COST', 'LANJUT_TERUKUR')
    passed = int(bool(c1)) + int(bool(c2)) + int(bool(c3))

    checks: list[dict[str, str]] = []
    if _num(fn_1d) and fn_1d > 0:
        checks.append({'label': 'Asing akumulasi', 'tone': 'good'})
    elif is_intel_acc:
        checks.append({'label': 'Anchor akumulasi 21D', 'tone': 'good'})
    if tilt_id == 'DOMINAN AKUMULASI':
        checks.append({'label': 'Buyer tilt dominan', 'tone': 'good'})
    elif _num(fn_1d) and fn_1d > 0:
        checks.append({'label': 'Lawan distribusi', 'tone': 'good'})
    if rel_vs_ihsg is not None and rel_vs_ihsg > 0:
        checks.append({'label': f'Lebih kuat dari IHSG ({rel_vs_ihsg:+.1f}%)', 'tone': 'good'})
    if _num(gap_pct):
        if gap_pct <= 5.0:
            checks.append({'label': f'Dekat modal ({gap_pct:+.1f}%)', 'tone': 'warn' if gap_pct < -2 else 'good'})
        elif gap_pct > 12.0:
            checks.append({'label': f'! Extended ({gap_pct:+.1f}% di atas modal)', 'tone': 'warn'})

    return {
        'presets': presets,
        'grup': grup_name,
        'watchlistCard': {
            'score': f'{passed}/3',
            'passed': passed,
            'checks': checks[:4],
            'relVsIhsgPct': rel_vs_ihsg,
            'ret20dPct': round(float(ticker_ret_20d), 1) if _num(ticker_ret_20d) else None,
            'tradeValue': rad.get('tradeValue'),
            'foreignNet1d': fn_1d,
            'foreignNet5d': fn_5d,
        },
    }
