"""Runtime contract validators for static Radar & Layer 2 JSON snapshots."""
from __future__ import annotations

from datetime import date
from math import isfinite
from typing import Any

SENSING_TAGS = {
    'STRONG_EARLY_ACC',
    'WATCH_SMART_MONEY',
    'NEUTRAL',
    'DISTRIBUTION_ALERT',
    'INSUFFICIENT_DATA',
}


def require(ok: bool, path: str) -> None:
    if not ok:
        raise ValueError(f'Kontrak Radar/Layer2 tidak valid: {path}')


def _check_finite(value: Any, path: str) -> None:
    if isinstance(value, float):
        require(isfinite(value), f'{path} (non-finite)')
    elif isinstance(value, dict):
        for k, v in value.items():
            _check_finite(v, f'{path}.{k}')
    elif isinstance(value, list):
        for i, v in enumerate(value):
            _check_finite(v, f'{path}[{i}]')


def validate_radar(payload: dict[str, Any]) -> None:
    _check_finite(payload, 'radar')
    require(payload.get('schemaVersion') == '1.0.0', 'radar.schemaVersion')
    require(isinstance(payload.get('generatedAt'), str) and bool(payload['generatedAt']), 'radar.generatedAt')
    if payload.get('dataAsOf') is not None:
        date.fromisoformat(payload['dataAsOf'][:10])
    require(isinstance(payload.get('sources'), dict), 'radar.sources')
    require(isinstance(payload.get('universeSummary'), dict), 'radar.universeSummary')
    cands = payload.get('candidates')
    require(isinstance(cands, list), 'radar.candidates')
    seen: set[str] = set()
    for row in cands:
        t = row.get('ticker')
        require(isinstance(t, str) and bool(t) and t not in seen, f'radar.candidate.ticker({t})')
        seen.add(t)
        require(row.get('sensingTag') in SENSING_TAGS, f'{t}.sensingTag')
        score = row.get('sensingScore')
        if score is not None:
            require(isinstance(score, (int, float)) and 0 <= score <= 100, f'{t}.sensingScore')
        bs = row.get('bootstrapStatus')
        require(isinstance(bs, dict) and isinstance(bs.get('isBootstrapping'), bool), f'{t}.bootstrapStatus')
        require(isinstance(bs.get('observedFlowSessions'), int) and bs['observedFlowSessions'] >= 0, f'{t}.observedFlowSessions')
        require(isinstance(row.get('sensingReasons'), list), f'{t}.sensingReasons')
        require(isinstance(row.get('warnings'), list), f'{t}.warnings')


def validate_layer2(payload: dict[str, Any]) -> None:
    _check_finite(payload, 'layer2')
    require(payload.get('schemaVersion') == '1.0.0', 'layer2.schemaVersion')
    require(isinstance(payload.get('generatedAt'), str) and bool(payload['generatedAt']), 'layer2.generatedAt')
    require(isinstance(payload.get('sources'), dict), 'layer2.sources')
    by_ticker = payload.get('byTicker')
    require(isinstance(by_ticker, dict), 'layer2.byTicker')
    for ticker, item in by_ticker.items():
        require(isinstance(ticker, str) and bool(ticker), 'layer2.ticker')
        require(isinstance(item, dict), f'layer2.byTicker.{ticker}')
        if item.get('sensing') is not None:
            require(item['sensing'].get('sensingTag') in SENSING_TAGS, f'layer2.{ticker}.sensingTag')
