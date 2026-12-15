"""Runtime contract validator for static data/bandar_intel.json snapshot."""
from __future__ import annotations

from datetime import date
from math import isfinite
from typing import Any

FLOW_PHASES = {'ACCELERATING', 'FADING', 'REVERSING', 'UNAVAILABLE'}
TILT_LABELS = {'DOMINAN AKUMULASI', 'BERIMBANG', 'DOMINAN DISTRIBUSI', 'BELUM TERUKUR'}
STATUSES = {'ok', 'no_campaign', 'insufficient_window', 'insufficient', 'bootstrap'}
CONFLUENCE_TIERS = {'STRONG', 'WATCH', 'NONE'}
COST_ZONES = {'DISKON_UNDERWATER', 'IDEAL_NEAR_COST', 'LANJUT_TERUKUR', 'EXTENDED_RAWAN_TP'}


def require(ok: bool, path: str) -> None:
    if not ok:
        raise ValueError(f'Kontrak Intel Bandar tidak valid: {path}')


def _check_finite(value: Any, path: str) -> None:
    if isinstance(value, float):
        require(isfinite(value), f'{path} (non-finite)')
    elif isinstance(value, dict):
        for k, v in value.items():
            _check_finite(v, f'{path}.{k}')
    elif isinstance(value, list):
        for i, v in enumerate(value):
            _check_finite(v, f'{path}[{i}]')


def validate_bandar_intel(payload: dict[str, Any]) -> None:
    _check_finite(payload, 'bandar_intel')
    require(payload.get('schemaVersion') == '1.0.0', 'schemaVersion')
    require(isinstance(payload.get('rulesVersion'), str) and bool(payload['rulesVersion']), 'rulesVersion')
    require(isinstance(payload.get('generatedAt'), str) and bool(payload['generatedAt']), 'generatedAt')
    if payload.get('dataAsOf') is not None:
        date.fromisoformat(str(payload['dataAsOf'])[:10])
    require(isinstance(payload.get('summary'), dict), 'summary')
    require(isinstance(payload.get('guardrail'), str) and bool(payload['guardrail']), 'guardrail')

    items = payload.get('items')
    require(isinstance(items, list), 'items')
    seen: set[str] = set()
    for row in items:
        t = row.get('ticker')
        require(isinstance(t, str) and bool(t) and t not in seen, f'item.ticker({t})')
        seen.add(t)
        require(row.get('status') in STATUSES, f'{t}.status')
        require(isinstance(row.get('insights'), list), f'{t}.insights')
        require(isinstance(row.get('flags'), list), f'{t}.flags')
        pulse = row.get('flowPulse') or {}
        require(pulse.get('phase') in FLOW_PHASES, f'{t}.flowPulse.phase')
        proj = row.get('projection') or {}
        if proj.get('valid'):
            close = row.get('lastClose')
            r1, mx = proj.get('r1'), proj.get('max')
            require(isinstance(r1, int) and isinstance(mx, int), f'{t}.projection.int_ticks')
            require(close is not None and close < r1 <= mx, f'{t}.projection.order')
        else:
            require(proj.get('r1') is None and proj.get('max') is None, f'{t}.projection.invalid_null')
        for skey in ('brokerStrength', 'recentStrength'):
            strength = row.get(skey)
            if strength is not None:
                require(strength.get('tiltLabelId') in TILT_LABELS, f'{t}.{skey}.tiltLabelId')
        cz = (row.get('positionContext') or {}).get('costZone')
        if cz is not None:
            require(cz in COST_ZONES, f'{t}.positionContext.costZone')
        conf = row.get('confluence2x')
        require(isinstance(conf, dict) and isinstance(conf.get('valid'), bool) and conf.get('tier') in CONFLUENCE_TIERS, f'{t}.confluence2x')
        rep = row.get('reportSummary')
        require(
            isinstance(rep, dict)
            and isinstance(rep.get('verdictOneLiner'), str)
            and isinstance(rep.get('bullFacts'), list)
            and isinstance(rep.get('bearRisks'), list)
            and isinstance(rep.get('executionChecklist'), list),
            f'{t}.reportSummary',
        )
