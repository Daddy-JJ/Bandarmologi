#!/usr/bin/env python3
"""Daily exchange-day auto-update orchestrator for Bandarmology IDX.

Scheduled for WIB (UTC+7): 18:00 primary, 19:30 fallback, 21:00 fallback.
Uses minimal MCP calls when skipping holidays/weekends or already-synced days:
  - 0 calls if weekend/holiday (unless --allow-catchup detects lag) or today already synced.
  - 2 calls (get_data_coverage + get_tick_coverage) to confirm remote EOD readiness before full ingest.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Sequence

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / 'data' / 'raw'
UNIVERSE_PATH = RAW_DIR / 'lq45_universe.json'
STORE_PATH = RAW_DIR / 'mcp_store.json'
WIB = timezone(timedelta(hours=7))

if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from ingest_mcp import _pick_complete_tick_date  # noqa: E402
from mcp_client import McpClient, load_local_env  # noqa: E402


@dataclass(frozen=True)
class UpdateDecision:
    status: str
    should_ingest: bool
    reason: str
    local_eod: str | None
    remote_eod: str | None
    remote_bt: str | None
    remote_tick: str | None


def is_exchange_day(date_str: str, holidays: Sequence[str] = ()) -> bool:
    """Return True if date_str (YYYY-MM-DD) is Mon-Fri and not listed in exchange holidays."""
    try:
        dt = datetime.strptime(date_str[:10], '%Y-%m-%d')
    except ValueError:
        return False
    if dt.weekday() >= 5:
        return False
    holiday_set = {str(h)[:10] for h in holidays if str(h).strip()}
    return date_str[:10] not in holiday_set


def _read_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    return json.loads(path.read_text(encoding='utf-8'))


def probe_remote_coverage(client: McpClient | None = None) -> dict[str, str | None]:
    """Spend 2 lightweight calls to check latest remote EOD, broker_trades, and tick dates."""
    cli = client or McpClient()
    data_cov = cli.call_tool('get_data_coverage', {}) or {}
    tick_cov = cli.call_tool('get_tick_coverage', {}) or {}
    cov_data = data_cov.get('data') or {}
    tick_data = tick_cov.get('data') or {}
    eod = (cov_data.get('daily_prices') or {}).get('sampai')
    bt = (cov_data.get('broker_trades') or {}).get('sampai') or eod
    tick = _pick_complete_tick_date(tick_data)
    return {
        'eodDate': eod,
        'brokerTradesDate': bt,
        'tickDate': tick,
        'sisaHariIni': str((cli.last_quota or {}).get('sisa_hari_ini') or ''),
    }


def decide_update_action(
    *,
    now_wib: datetime,
    holidays: Sequence[str],
    store_path: Path = STORE_PATH,
    probe_fn: Callable[[], dict[str, str | None]] | None = None,
    allow_catchup: bool = False,
    force: bool = False,
) -> UpdateDecision:
    """Decide whether to ingest & rebuild today, wait for fallback, or skip with 0 wasted calls."""
    today_wib = now_wib.astimezone(WIB).strftime('%Y-%m-%d')
    store = _read_json(store_path, {})
    sources = store.get('sources') or {}
    local_eod = sources.get('eodDate')
    local_bt = sources.get('brokerTradesDate') or local_eod
    exchange_day = is_exchange_day(today_wib, holidays)

    if not force:
        if exchange_day and local_eod and local_bt and local_eod >= today_wib and local_bt >= today_wib:
            return UpdateDecision(
                status='already_synced',
                should_ingest=False,
                reason=f'Data lokal sudah sinkron untuk hari bursa {today_wib}.',
                local_eod=local_eod,
                remote_eod=local_eod,
                remote_bt=local_bt,
                remote_tick=sources.get('tickDate'),
            )
        if not exchange_day and not allow_catchup:
            return UpdateDecision(
                status='skip_non_exchange_day',
                should_ingest=False,
                reason=f'{today_wib} bukan hari bursa aktif BEI (akhir pekan/libur).',
                local_eod=local_eod,
                remote_eod=None,
                remote_bt=None,
                remote_tick=None,
            )

    remote = (probe_fn or probe_remote_coverage)()
    remote_eod = remote.get('eodDate')
    remote_bt = remote.get('brokerTradesDate') or remote_eod
    remote_tick = remote.get('tickDate')

    if force and (remote_eod or remote_bt):
        return UpdateDecision(
            status='sync_forced',
            should_ingest=True,
            reason=f'Force sync dipicu (remote eod={remote_eod}, bt={remote_bt}).',
            local_eod=local_eod,
            remote_eod=remote_eod,
            remote_bt=remote_bt,
            remote_tick=remote_tick,
        )

    if exchange_day and remote_eod and remote_bt and remote_eod >= today_wib and remote_bt >= today_wib:
        return UpdateDecision(
            status='sync_today',
            should_ingest=True,
            reason=f'Data EOD & broker trades hari ini ({today_wib}) sudah tersedia di MCP.',
            local_eod=local_eod,
            remote_eod=remote_eod,
            remote_bt=remote_bt,
            remote_tick=remote_tick,
        )

    if (remote_eod and (not local_eod or remote_eod > local_eod)) or (remote_bt and (not local_bt or remote_bt > local_bt)):
        return UpdateDecision(
            status='sync_catchup',
            should_ingest=True,
            reason=f'Catch-up sesi baru tersedia di MCP (lokal={local_eod} -> remote={remote_eod}).',
            local_eod=local_eod,
            remote_eod=remote_eod,
            remote_bt=remote_bt,
            remote_tick=remote_tick,
        )

    if exchange_day:
        return UpdateDecision(
            status='waiting_fallback',
            should_ingest=False,
            reason=f'EOD {today_wib} belum tersedia di MCP (baru {remote_eod}); menunggu slot fallback berikutnya.',
            local_eod=local_eod,
            remote_eod=remote_eod,
            remote_bt=remote_bt,
            remote_tick=remote_tick,
        )

    return UpdateDecision(
        status='up_to_date',
        should_ingest=False,
        reason=f'Tidak ada sesi baru setelah {local_eod} pada hari non-bursa.',
        local_eod=local_eod,
        remote_eod=remote_eod,
        remote_bt=remote_bt,
        remote_tick=remote_tick,
    )


def _run_cmd(cmd: list[str]) -> None:
    res = subprocess.run(cmd, cwd=str(ROOT), check=False)
    if res.returncode != 0:
        raise RuntimeError(f"Perintah gagal (exit {res.returncode}): {' '.join(cmd)}")


def _resolve_slot_label(now_wib: datetime, explicit_slot: str) -> str:
    if explicit_slot != 'auto':
        return explicit_slot
    hhmm = now_wib.hour * 60 + now_wib.minute
    if hhmm >= 20 * 60 + 30:
        return '21:00 WIB (fallback-2)'
    if hhmm >= 19 * 60:
        return '19:30 WIB (fallback-1)'
    if hhmm >= 17 * 60 + 45:
        return '18:00 WIB (primary)'
    return f'{now_wib.strftime("%H:%M")} WIB (catchup)'


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--slot', default='auto', choices=['auto', '18:00', '19:30', '21:00'])
    parser.add_argument('--allow-catchup', action='store_true', help='Catch up missed prior sessions when run outside today closing window.')
    parser.add_argument('--force', action='store_true', help='Force ingest and engine rebuild regardless of local cache/holiday gate.')
    parser.add_argument('--skip-ingest', action='store_true', help='Skip MCP ingest and only rebuild engine JSON outputs.')
    parser.add_argument('--skip-yfinance', action='store_true', help='Lewati ingest OHLCV/IHSG gratis dari Yahoo Finance.')
    parser.add_argument('--max-calls', type=int, default=85, help='Max MCP calls for daily ingest.')
    parser.add_argument('--reserve-calls', type=int, default=10, help='Minimum daily quota sisa_hari_ini to reserve.')
    parser.add_argument('--pace', type=float, default=2.6, help='Seconds pause between MCP calls.')
    args = parser.parse_args(argv)

    load_local_env(ROOT)
    now_wib = datetime.now(WIB)
    universe = _read_json(UNIVERSE_PATH, {'holidays': []})
    holidays = universe.get('holidays') or []
    slot_label = _resolve_slot_label(now_wib, args.slot)
    has_eodmax = bool(os.environ.get('EODMAX_API_KEY'))
    has_mcp = bool(os.environ.get('MCP_API_KEY'))
    ran_eodmax = False
    should_rebuild = False

    if args.skip_ingest:
        decision = UpdateDecision(
            status='rebuild_only',
            should_ingest=True,
            reason='Rebuild engine tanpa ingest MCP/EODMAX (--skip-ingest).',
            local_eod=(_read_json(STORE_PATH, {}).get('sources') or {}).get('eodDate'),
            remote_eod=None,
            remote_bt=None,
            remote_tick=None,
        )
        should_rebuild = True
        print(f'[daily-update] slot={slot_label} status={decision.status} | {decision.reason}')
    else:
        if not args.skip_yfinance:
            prev_yf_eod = (_read_json(STORE_PATH, {}).get('sources') or {}).get('eodDate')
            try:
                _run_cmd([sys.executable, 'scripts/ingest_yfinance.py', '--range', '1mo'])
                after_yf = (_read_json(STORE_PATH, {}).get('sources') or {})
                if after_yf.get('eodDate') != prev_yf_eod or args.force:
                    should_rebuild = True
            except Exception as exc:  # noqa: BLE001 - continue to EODMAX/MCP
                print(f'[daily-update] Yahoo Finance EOD dilewati ({exc}).')

        if has_eodmax:
            prev_eod = (_read_json(STORE_PATH, {}).get('sources') or {}).get('eodDate')
            prev_bt = (_read_json(STORE_PATH, {}).get('sources') or {}).get('brokerTradesDate')
            try:
                _run_cmd([sys.executable, 'scripts/ingest_eodmax.py'])
                ran_eodmax = True
                after_src = (_read_json(STORE_PATH, {}).get('sources') or {})
                if after_src.get('eodDate') != prev_eod or after_src.get('brokerTradesDate') != prev_bt or args.force:
                    should_rebuild = True
            except Exception as exc:  # noqa: BLE001 - allow MCP fallback/rebuild
                print(f'[daily-update] EODMAX gagal ({exc}); lanjut ke Mesinsaham MCP bila tersedia.')

        if has_mcp:
            try:
                cur_src = (_read_json(STORE_PATH, {}).get('sources') or {})
                layer2_behind = bool(
                    cur_src.get('eodDate')
                    and ((cur_src.get('orderbookDate') or '') < cur_src['eodDate'] or (cur_src.get('tickDate') or '') < cur_src['eodDate'])
                )
                decision = decide_update_action(
                    now_wib=now_wib,
                    holidays=holidays,
                    store_path=STORE_PATH,
                    allow_catchup=args.allow_catchup,
                    force=args.force or layer2_behind,
                )
                print(f'[daily-update] slot={slot_label} status={decision.status} | {decision.reason}')
                if decision.should_ingest:
                    _run_cmd([
                        sys.executable,
                        'scripts/ingest_mcp.py',
                        '--max-calls', str(args.max_calls),
                        '--reserve-calls', str(args.reserve_calls),
                        '--pace', str(args.pace),
                    ])
                    should_rebuild = True
            except RuntimeError as exc:
                print(f'[daily-update] Mesinsaham MCP dilewati ({exc}).')
                if not ran_eodmax:
                    raise
        elif not ran_eodmax:
            print('[daily-update] Tidak ada EODMAX_API_KEY maupun MCP_API_KEY yang aktif.')
            return 1

    if not should_rebuild:
        print(f'[daily-update] slot={slot_label} status=up_to_date | Tidak ada data baru yang perlu dibangun ulang.')
        return 0

    for script in (
        'scripts/build_data.py',
        'scripts/build_decisions.py',
        'scripts/build_radar.py',
        'scripts/build_bandar_intel.py',
        'scripts/build_market_pulse.py',
        'scripts/build_broker_pnl.py',
    ):
        _run_cmd([sys.executable, script])

    updated_sources = (_read_json(STORE_PATH, {}).get('sources') or {})
    print(
        f'[daily-update] selesai: provider={updated_sources.get("provider")}, '
        f'eodDate={updated_sources.get("eodDate")}, '
        f'brokerTradesDate={updated_sources.get("brokerTradesDate")}, '
        f'tickDate={updated_sources.get("tickDate")}'
    )
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
