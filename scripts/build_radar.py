"""Build validated static Radar (data/radar.json) & Layer 2 (data/layer2.json) snapshots."""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
from typing import Any

from ai_brief_engine import build_radar_ai_brief
from radar_contract import validate_layer2, validate_radar
from radar_engine import evaluate_radar_universe

ROOT = Path(__file__).resolve().parents[1]


def _read_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    return json.loads(path.read_text(encoding='utf-8'))


def _write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(',', ':')) + '\n', encoding='utf-8')
    tmp.replace(path)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--radar-output', type=Path, default=ROOT / 'data' / 'radar.json')
    parser.add_argument('--layer2-output', type=Path, default=ROOT / 'data' / 'layer2.json')
    args = parser.parse_args()

    raw_dir = ROOT / 'data' / 'raw'
    universe = _read_json(raw_dir / 'lq45_universe.json', {'lq45': [], 'core15': [], 'watchBrokers': []})
    mcp_store = _read_json(raw_dir / 'mcp_store.json', {'sources': {}, 'quota': {}, 'scans': {}, 'tickers': {}})
    decisions_payload = _read_json(ROOT / 'data' / 'decisions.json', {'dataAsOf': None, 'decisions': []})

    now = datetime.now(timezone(timedelta(hours=7))).isoformat(timespec='seconds')
    radar_payload, layer2_payload = evaluate_radar_universe(
        universe=universe,
        mcp_store=mcp_store,
        decisions_payload=decisions_payload,
        generated_at=now,
    )
    existing_intel = _read_json(ROOT / 'data' / 'bandar_intel.json', {'items': []})
    radar_payload['aiBrief'] = build_radar_ai_brief(radar_payload, intel_items=existing_intel.get('items'))
    validate_radar(radar_payload)
    validate_layer2(layer2_payload)
    _write_json(args.radar_output, radar_payload)
    _write_json(args.layer2_output, layer2_payload)
    summary = radar_payload['universeSummary']
    print(
        f"Validated Radar ({summary['totalTracked']} emiten: LQ45={summary['lq45Count']}, "
        f"StrongAcc={summary['strongEarlyAccCount']}, Watch={summary['watchSmartMoneyCount']}, "
        f"Bootstrapping={summary['bootstrappingCount']}) -> {args.radar_output} & {args.layer2_output}"
    )


if __name__ == '__main__':
    main()
