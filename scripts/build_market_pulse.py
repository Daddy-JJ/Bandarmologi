"""Build static data/market_pulse.json deterministically from local archive."""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
from typing import Any

from market_pulse_engine import build_market_pulse

ROOT = Path(__file__).resolve().parents[1]


def _read_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    return json.loads(path.read_text(encoding='utf-8'))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'data' / 'market_pulse.json')
    args = parser.parse_args()

    raw_dir = ROOT / 'data' / 'raw'
    payload = build_market_pulse(
        mcp_store=_read_json(raw_dir / 'mcp_store.json', {'sources': {}, 'scans': {}, 'tickers': {}, 'ihsg': []}),
        legacy_ihsg=_read_json(raw_dir / 'ihsg.json', {'records': []}),
        radar_payload=_read_json(ROOT / 'data' / 'radar.json', {'candidates': []}),
        bandar_intel=_read_json(ROOT / 'data' / 'bandar_intel.json', {'items': []}),
        conglomerates_cfg=_read_json(raw_dir / 'conglomerates.json', {'groups': [], 'aliases': {}}),
    )
    payload['generatedAt'] = datetime.now(timezone(timedelta(hours=7))).isoformat(timespec='seconds')
    args.output.parent.mkdir(parents=True, exist_ok=True)
    tmp = args.output.with_suffix('.tmp')
    tmp.write_text(json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(',', ':')) + '\n', encoding='utf-8')
    tmp.replace(args.output)
    print(f'Built market_pulse -> {args.output} ({args.output.stat().st_size / 1024:.1f} KB, score={payload["sentiment"]["score"]})')


if __name__ == '__main__':
    main()
