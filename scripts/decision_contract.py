"""Runtime contract for the static decision API."""
from __future__ import annotations

from datetime import date
from math import isfinite
from typing import Any

DECISIONS = {'A': {'BUY_SETUP'}, 'B': {'WATCHLIST_ACTIVE'},
             'C': {'WATCHLIST_PASSIVE', 'WAIT_AND_SEE'}, 'D': {'WAIT_AND_SEE'}}
QUALITY_STATUSES = {'ok', 'partial', 'stale', 'insufficient'}
PIPELINE_STATUSES = {'PASS', 'WARN', 'FAIL', 'UNAVAILABLE'}
COMPONENT_STATUSES = {'passed', 'failed', 'unavailable'}


def require(ok: bool, path: str) -> None:
    if not ok:
        raise ValueError(f'Kontrak API tidak valid: {path}')


def _check_finite(value: Any, path: str) -> None:
    if isinstance(value, float):
        require(isfinite(value), f'{path} (non-finite)')
    elif isinstance(value, dict):
        for k, v in value.items():
            _check_finite(v, f'{path}.{k}')
    elif isinstance(value, list):
        for i, v in enumerate(value):
            _check_finite(v, f'{path}[{i}]')


def validate_snapshot(payload: dict[str, Any]) -> None:
    _check_finite(payload, 'root')
    require(payload.get('schemaVersion') == '1.0.0', 'schemaVersion')
    rows = payload.get('decisions')
    require(isinstance(rows, list), 'decisions')
    seen = set()
    for row in rows:
        ticker = row.get('ticker')
        require(isinstance(ticker, str) and bool(ticker) and ticker not in seen, 'ticker')
        seen.add(ticker)
        require(isinstance(row.get('rulesVersion'), str) and bool(row['rulesVersion']), f'{ticker}.rulesVersion')
        require(date.fromisoformat(row['data_as_of'][:10]) is not None, f'{ticker}.data_as_of')
        require(isinstance(row.get('number_of_sessions'), int) and row['number_of_sessions'] >= 0, f'{ticker}.number_of_sessions')
        src = row.get('source')
        require(isinstance(src, list) and bool(src) and all(isinstance(s, str) and bool(s) for s in src), f'{ticker}.source')
        require(row.get('data_quality_status') in QUALITY_STATUSES, f'{ticker}.data_quality_status')
        dr = row.get('date_range')
        require(isinstance(dr, dict) and 'start' in dr and 'end' in dr, f'{ticker}.date_range')
        if dr['start'] is not None or dr['end'] is not None:
            require(dr['start'] is not None and dr['end'] is not None, f'{ticker}.date_range.pair')
            require(date.fromisoformat(dr['start']) <= date.fromisoformat(dr['end']), f'{ticker}.date_range.order')
        for key in ('fact', 'estimate', 'opinion'):
            require(isinstance(row.get(key), dict), f'{ticker}.{key}')
        for key in ('phase', 'trigger', 'risk', 'flow', 'score'):
            require(key in row, f'{ticker}.{key}')
        score = row['score']
        require(isinstance(score, dict) and isinstance(score.get('components'), dict), f'{ticker}.score')
        if score.get('total') is not None:
            require(0 <= score['total'] <= 10, f'{ticker}.score.total')
        for cname, comp in score['components'].items():
            require(isinstance(comp, dict) and comp.get('status') in COMPONENT_STATUSES, f'{ticker}.score.components.{cname}')
        for key in ('campaigns', 'warnings', 'pipeline', 'tree'):
            require(isinstance(row.get(key), list), f'{ticker}.{key}')
        for camp in row['campaigns']:
            wins = camp.get('windows')
            require(isinstance(wins, dict) and {'5', '10', '21', '63'} <= set(wins), f'{ticker}.campaigns.windows')
        require(len(row['pipeline']) == 4, f'{ticker}.pipeline')
        for gate in row['pipeline']:
            require(isinstance(gate.get('name'), str) and gate.get('status') in PIPELINE_STATUSES, f'{ticker}.pipeline.status')
        for node in row['tree']:
            for key in ('nodeId', 'question', 'answer', 'evidence', 'nextNode', 'blockedReason'):
                require(key in node, f'{ticker}.tree.{key}')
        rating = row.get('rating')
        require(row.get('decision') in DECISIONS.get(rating, set()), f'{ticker}.decision/rating')
        plan = row.get('tradingPlan')
        require((rating == 'A') == bool(plan), f'{ticker}.tradingPlan/rating')
        if plan:
            for key in ('entryZone', 'stopLoss', 'tp1', 'tp2', 'invalidationConditions', 'holdingPeriod', 'positionSizingFormula'):
                require(bool(plan.get(key)), f'{ticker}.tradingPlan.{key}')
            ez, sl, tp1, tp2 = plan['entryZone'], plan['stopLoss'], plan['tp1'], plan['tp2']
            require(sl['price'] < ez['low'] <= ez['high'] < tp1['price'] < tp2['price'], f'{ticker}.tradingPlan.order')
            require(plan['riskRewardTP1'] >= 1.5, f'{ticker}.tradingPlan.riskRewardTP1')
        cal = row.get('calendar')
        require(isinstance(cal, dict) and all(isinstance(cal.get(k), list) for k in ('dates', 'brokers', 'rows')), f'{ticker}.calendar')
        for crow in cal['rows']:
            bv, sv, nv = crow.get('buyValue'), crow.get('sellValue'), crow.get('netValue')
            require(isinstance(crow.get('date'), str) and isinstance(crow.get('brokerCode'), str), f'{ticker}.calendar.row')
            require(bv is not None and sv is not None and bv >= 0 and sv >= 0, f'{ticker}.calendar.values')
            if nv is not None:
                require(abs(nv - (bv - sv)) <= 1, f'{ticker}.calendar.reconcile')
        dom = cal.get('dominance')
        if dom is not None:
            require(isinstance(dom, list) and len(dom) == len(cal['dates']), f'{ticker}.calendar.dominance')
            for idx, drow in enumerate(dom):
                require(isinstance(drow, dict), f'{ticker}.calendar.dominance[{idx}]')
                reg = drow.get('r')
                require(reg in {'FOREIGN', 'DOMESTIC', 'NETRAL', None}, f'{ticker}.calendar.dominance[{idx}].r')
                if reg is None:
                    require(isinstance(drow.get('why'), str) and bool(drow['why']), f'{ticker}.calendar.dominance[{idx}].why')
                else:
                    require(isinstance(drow.get('f'), (int, float)) and isfinite(drow['f']), f'{ticker}.calendar.dominance[{idx}].f')
                    require(isinstance(drow.get('p'), (int, float)) and isfinite(drow['p']), f'{ticker}.calendar.dominance[{idx}].p')
