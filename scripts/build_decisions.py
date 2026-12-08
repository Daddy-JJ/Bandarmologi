"""Build the static decision API from the local archive; validate before publish."""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
from typing import Any

from decision_contract import validate_snapshot
from decision_engine import RULES_VERSION, evaluate
from decision_inputs import load_inputs

ROOT = Path(__file__).resolve().parents[1]
SOURCES = [
    'Mesinsaham MCP OHLCV & broker trades (primer)',
    'Arsip EODMAX historis & registry broker (kontinuitas lokal)',
]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'data' / 'decisions.json')
    args = parser.parse_args()
    now = datetime.now(timezone(timedelta(hours=7))).isoformat(timespec='seconds')
    decisions: list[dict[str, Any]] = []
    as_ofs: list[str] = []
    for item in load_inputs(ROOT / 'data' / 'raw'):
        row = evaluate(**item, evaluated_at=now, source=SOURCES)
        row['ticker'] = item['ticker']
        row['calendar'] = dict(dates=item['sessions'][-21:], brokers=sorted({r['brokerCode'] for r in item['flows']}),
                               rows=[r for r in item['flows'] if r['date'] in item['sessions'][-21:]])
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
