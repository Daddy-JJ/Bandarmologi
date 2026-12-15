"""Build compact data/broker_pnl.json (Chart OHLCV + Broker Overlay + Broker P/L Leaderboard)."""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
from typing import Any

from broker_pnl_engine import build_broker_pnl_and_charts

ROOT = Path(__file__).resolve().parents[1]


def _read_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    return json.loads(path.read_text(encoding='utf-8'))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'data' / 'broker_pnl.json')
    args = parser.parse_args()

    raw_dir = ROOT / 'data' / 'raw'
    payload = build_broker_pnl_and_charts(
        mcp_store=_read_json(raw_dir / 'mcp_store.json', {'sources': {}, 'tickers': {}}),
        bandar_intel=_read_json(ROOT / 'data' / 'bandar_intel.json', {'items': []}),
        conglomerates_cfg=_read_json(raw_dir / 'conglomerates.json', {'groups': [], 'aliases': {}}),
        decisions_payload=_read_json(ROOT / 'data' / 'decisions.json', {'decisions': []}),
    )
    payload['generatedAt'] = datetime.now(timezone(timedelta(hours=7))).isoformat(timespec='seconds')
    args.output.parent.mkdir(parents=True, exist_ok=True)
    tmp = args.output.with_suffix('.tmp')
    tmp.write_text(json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(',', ':')) + '\n', encoding='utf-8')
    tmp.replace(args.output)
    print(f'Built broker_pnl -> {args.output} ({len(payload["tickers"])} tickers, {args.output.stat().st_size / 1024:.1f} KB)')


if __name__ == '__main__':
    main()
