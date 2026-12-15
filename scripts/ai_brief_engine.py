"""Build compact, pre-digested deterministic AI briefs for fast, low-hallucination LLM synthesis."""
from __future__ import annotations

from typing import Any, Mapping


def _fmt_idr(val: Any) -> str:
    if val is None or not isinstance(val, (int, float)):
        return '—'
    sign = '+' if val > 0 else '-' if val < 0 else ''
    av = abs(float(val))
    if av >= 1e12:
        return f'{sign}Rp {av / 1e12:.2f} T'
    if av >= 1e9:
        return f'{sign}Rp {av / 1e9:.1f} M'
    if av >= 1e6:
        return f'{sign}Rp {av / 1e6:.0f} Jt'
    return f'{sign}Rp {int(round(av)):,}'


def _fmt_price(val: Any) -> str:
    if val is None or not isinstance(val, (int, float)):
        return '—'
    return f'Rp {int(round(val)):,}'


def _fmt_pct(val: Any, decimals: int = 1) -> str:
    if val is None or not isinstance(val, (int, float)):
        return '—'
    sign = '+' if val > 0 else ''
    return f'{sign}{val:.{decimals}f}%'


def build_intel_item_ai_brief(
    item: Mapping[str, Any],
    radar_row: Mapping[str, Any] | None = None,
    decision_row: Mapping[str, Any] | None = None,
    layer2_row: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Produce a compact (<500B) deterministic summary of Intel 21D + Radar + Decision + Layer 2 for LLM prompts."""
    ticker = str(item.get('ticker') or '—')
    status = str(item.get('status') or 'bootstrap')
    close = item.get('lastClose')
    rating = (decision_row or {}).get('rating') or item.get('decisionRating')
    action = (decision_row or {}).get('decision') or item.get('decisionAction')
    score = item.get('sensingScore')
    tag = item.get('sensingTag')
    conf = item.get('confluence2x') or {}
    camp = item.get('campaign') or {}
    leader = camp.get('leader')
    cand = camp.get('leaderCandidate')
    pulse = item.get('flowPulse') or {}
    ctx = item.get('positionContext') or {}
    proj = item.get('projection') or {}

    ob = (radar_row or {}).get('orderBook') or (layer2_row or {}).get('orderBook') or {}
    tf = (radar_row or {}).get('tickFlow') or (layer2_row or {}).get('tickFlow') or {}
    fn = (radar_row or {}).get('fundamentals') or (layer2_row or {}).get('fundamentals') or {}

    conf_txt = f"Konfluensi {conf.get('tier')}" if conf.get('valid') else 'Non-Konfluensi'
    headline = (
        f"{ticker} ({_fmt_price(close)}) · Decision v1: Rating {rating or '—'} ({action or 'Bootstrap'}) · "
        f"Intel 21D: {status} · Smart Money: {score if score is not None else '—'}/100 ({tag or '—'}) · {conf_txt}"
    )

    facts: list[str] = []
    if leader:
        cons = f"{leader['consistency'] * 100:.0f}% beli" if leader.get('consistency') is not None else '—'
        share = f"{ctx['leaderLotShare'] * 100:.1f}% vol" if ctx.get('leaderLotShare') is not None else '—'
        facts.append(
            f"Akumulator inti {leader.get('brokerCode')}: {_fmt_idr(leader.get('netValue'))} "
            f"({share}, {cons}, cost {_fmt_price(leader.get('netCost'))}, gap {_fmt_pct(ctx.get('costGapPct'))})"
        )
    elif cand:
        facts.append(f"Kandidat {cand.get('brokerCode')} ({_fmt_idr(cand.get('netValue'))}) gagal gate 21D")

    w5 = (pulse.get('windowsIdr') or {}).get('5')
    if pulse.get('phase') and pulse.get('phase') != 'UNAVAILABLE':
        facts.append(f"Denyut 3/5/21D: {pulse.get('phase')} (5S: {_fmt_idr(w5)})")

    if tf.get('foreignNetPct') is not None:
        facts.append(f"Tick Asing: {_fmt_pct(tf.get('foreignNetPct'))} ({_fmt_idr(tf.get('foreignNetRp'))})")
    if ob.get('obi5') is not None:
        spr = ob.get('spreadBps') if ob.get('spreadBps') is not None else ob.get('spread_bps')
        spr_txt = f", spread {spr:.0f} bps" if spr is not None else ''
        facts.append(f"Order Book OBI5: {ob['obi5']:+.2f}{spr_txt}")
    az = fn.get('altmanZ') if fn.get('altmanZ') is not None else fn.get('altman_z')
    az_zona = fn.get('altmanZona') or fn.get('altman_zona')
    if az is not None or az_zona:
        facts.append(f"Neraca: {az_zona or '—'} (Altman Z {az:.2f})" if az is not None else f"Neraca: {az_zona}")

    risks: list[str] = []
    if status == 'bootstrap':
        risks.append(f"Bootstrap {item.get('observedFlowSessions', 0)}/21 sesi")
    why_not = (decision_row or {}).get('whyNotBuyNow')
    if why_not:
        risks.append(str(why_not)[:140])
    if ctx.get('underwater'):
        risks.append(f"Bandar underwater ({_fmt_pct(ctx.get('costGapPct'))})")
    if ctx.get('extendedAboveCost'):
        risks.append(f"Harga extended {_fmt_pct(ctx.get('costGapPct'))} di atas cost")
    if pulse.get('phase') == 'REVERSING':
        risks.append('Arus 3/5D berbalik arah (REVERSING)')
    if 'FLOW_TAPE_DIVERGENCE' in (item.get('flags') or []):
        risks.append('Divergensi arus 21D vs tick/OB negatif')
    if az is None and not az_zona:
        risks.append('Neraca/Altman Z belum tersedia (null)')

    return {
        'headline': headline,
        'facts': facts[:5],
        'risks': risks[:4],
        'scenarios': {
            'costZone': ctx.get('costZone'),
            'nearestSupply': ctx.get('nearestSupplyReference'),
            'r1': proj.get('r1') if proj.get('valid') else None,
            'upsideR1Pct': proj.get('upsideR1Pct') if proj.get('valid') else None,
            'max': proj.get('max') if proj.get('valid') else None,
        },
    }


def build_radar_ai_brief(
    radar_payload: Mapping[str, Any],
    intel_items: list[Mapping[str, Any]] | None = None,
) -> dict[str, Any]:
    """Produce a compact (<2KB) deterministic summary of Smart Money + Intel Bandar + Confluence 2x."""
    cands = list(radar_payload.get('candidates') or [])
    summary = radar_payload.get('universeSummary') or {}
    intel_by_t = {str(x.get('ticker')): x for x in (intel_items or []) if x.get('ticker')}

    sm_top = []
    for c in [x for x in cands if x.get('sensingTag') in ('STRONG_EARLY_ACC', 'WATCH_SMART_MONEY')][:6]:
        t = c.get('ticker')
        boot = (c.get('bootstrapStatus') or {}).get('isBootstrapping')
        obs = (c.get('bootstrapStatus') or {}).get('observedFlowSessions', 0)
        ob = c.get('orderBook') or {}
        tf = c.get('tickFlow') or {}
        sm_top.append({
            't': t,
            'sc': c.get('sensingScore'),
            'tag': c.get('sensingTag'),
            'boot': f'{obs}/10' if boot else 'full',
            'obi5': ob.get('obi5'),
            'tickPct': tf.get('foreignNetPct'),
            'why': '; '.join((c.get('sensingReasons') or [])[:2])[:110],
        })

    conf_top = []
    ib_top = []
    for it in (intel_items or []):
        if (it.get('confluence2x') or {}).get('valid') and len(conf_top) < 6:
            ld = (it.get('campaign') or {}).get('leader') or {}
            conf_top.append({
                't': it.get('ticker'),
                'tier': it['confluence2x'].get('tier'),
                'sc': it.get('sensingScore'),
                'brk': ld.get('brokerCode'),
                'phase': (it.get('flowPulse') or {}).get('phase'),
                'gapPct': (it.get('positionContext') or {}).get('costGapPct'),
            })
        elif it.get('status') == 'ok' and len(ib_top) < 5:
            ld = (it.get('campaign') or {}).get('leader') or {}
            ib_top.append({
                't': it.get('ticker'),
                'brk': ld.get('brokerCode'),
                'phase': (it.get('flowPulse') or {}).get('phase'),
                'gapPct': (it.get('positionContext') or {}).get('costGapPct'),
            })

    dom = [
        {'brk': b.get('brokerCode'), 'type': b.get('brokerType'), 'net': _fmt_idr(b.get('netValueTotal'))}
        for b in (radar_payload.get('dominantBrokers') or [])[:5]
    ]

    return {
        'asOf': radar_payload.get('dataAsOf'),
        'counts': {
            'total': summary.get('totalTracked', len(cands)),
            'smStrong': summary.get('strongEarlyAccCount', 0),
            'smWatch': summary.get('watchSmartMoneyCount', 0),
            'bootstrap': summary.get('bootstrappingCount', 0),
            'confluence2x': sum(1 for x in (intel_items or []) if (x.get('confluence2x') or {}).get('valid')),
            'intelValid': sum(1 for x in (intel_items or []) if x.get('status') == 'ok'),
        },
        'topConfluence': conf_top,
        'topSmartMoney': sm_top,
        'topIntelBandar': ib_top,
        'dominantBrokers': dom,
    }
