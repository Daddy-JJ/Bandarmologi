"""Build the static decision API from the local archive; validate before publish."""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
from typing import Any

from decision_contract import validate_snapshot
from decision_engine import RULES_VERSION, build_market_dominance_series, evaluate
from decision_inputs import load_inputs

ROOT = Path(__file__).resolve().parents[1]
SOURCES = [
    'Mesinsaham MCP OHLCV & broker trades (primer)',
    'Arsip EODMAX historis & registry broker (kontinuitas lokal)',
]
MAX_CAMPAIGNS_CORE15 = 8
MAX_CAMPAIGNS_NON_CORE = 4


def _compact_campaign(camp: dict[str, Any]) -> dict[str, Any]:
    """Strip unused heavy lag-correlation maps and trim float precision for static budget."""
    wins_out: dict[str, Any] = {}
    for wkey, wval in (camp.get('windows') or {}).items():
        if not isinstance(wval, dict):
            continue
        wcopy = {k: v for k, v in wval.items() if k != 'correlations'}
        for fkey in ('coverage', 'vwapBuy', 'vwapSell', 'netCost', 'buyDayRatio', 'sellDayRatio'):
            val = wcopy.get(fkey)
            if isinstance(val, float):
                wcopy[fkey] = round(val, 4)
        wins_out[wkey] = wcopy
    return {
        'brokerCode': camp.get('brokerCode'),
        'brokerOrigin': camp.get('brokerOrigin'),
        'brokerName': camp.get('brokerName'),
        'classification': camp.get('classification'),
        'rotation': camp.get('rotation'),
        'windows': wins_out,
    }


def _compact_calendar_row(crow: dict[str, Any]) -> dict[str, Any]:
    """Keep only numeric/date/code fields required by UI & decision_contract."""
    out = {
        'date': crow.get('date'),
        'brokerCode': crow.get('brokerCode'),
        'buyValue': crow.get('buyValue'),
        'sellValue': crow.get('sellValue'),
        'netValue': crow.get('netValue'),
        'buyVolume': crow.get('buyVolume'),
        'sellVolume': crow.get('sellVolume'),
        'netVolume': crow.get('netVolume'),
        'buyAvgPrice': round(crow['buyAvgPrice'], 2) if isinstance(crow.get('buyAvgPrice'), float) else crow.get('buyAvgPrice'),
        'sellAvgPrice': round(crow['sellAvgPrice'], 2) if isinstance(crow.get('sellAvgPrice'), float) else crow.get('sellAvgPrice'),
    }
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'data' / 'decisions.json')
    args = parser.parse_args()
    universe_path = ROOT / 'data' / 'raw' / 'lq45_universe.json'
    core15 = set(json.loads(universe_path.read_text(encoding='utf-8')).get('core15') or []) if universe_path.is_file() else set()
    now = datetime.now(timezone(timedelta(hours=7))).isoformat(timespec='seconds')
    decisions: list[dict[str, Any]] = []
    as_ofs: list[str] = []
    for item in load_inputs(ROOT / 'data' / 'raw'):
        row = evaluate(**item, evaluated_at=now, source=SOURCES)
        row['ticker'] = item['ticker']
        campaigns = list(row.get('campaigns') or [])
        campaigns.sort(
            key=lambda c: (
                0 if c.get('classification') != 'noise' else 1,
                -abs(((c.get('windows') or {}).get('21') or {}).get('netValue') or 0),
                c.get('brokerCode') or '',
            )
        )
        max_camps = MAX_CAMPAIGNS_CORE15 if item['ticker'] in core15 else MAX_CAMPAIGNS_NON_CORE
        row['campaigns'] = [_compact_campaign(c) for c in campaigns[:max_camps]]
        sessions_21 = item['sessions'][-21:]
        bars_by_date = {b['date']: b for b in item.get('bars') or [] if b.get('date')}
        dominance = build_market_dominance_series(sessions_21, bars_by_date, item.get('foreign') or {})
        cal_brokers = sorted({c['brokerCode'] for c in row['campaigns'] if c.get('brokerCode')})
        cal_broker_set = set(cal_brokers)
        row['calendar'] = dict(
            dates=sessions_21,
            brokers=cal_brokers,
            rows=[
                _compact_calendar_row(r)
                for r in item['flows']
                if r['date'] in sessions_21 and r['brokerCode'] in cal_broker_set
            ],
            dominance=dominance,
        )
        as_ofs.append(row['data_as_of'])
        decisions.append(row)
    payload = dict(
        schemaVersion='1.0.0',
        rulesVersion=RULES_VERSION,
        generatedAt=now,
        dataAsOf=max(as_ofs, default=None),
        decisions=decisions,
    )
    validate_snapshot(payload)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temp = args.output.with_suffix('.tmp')
    temp.write_text(json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(',', ':')) + '\n', encoding='utf-8')
    temp.replace(args.output)
    print(f'Validated {len(decisions)} decisions -> {args.output}')


if __name__ == '__main__':
    main()
