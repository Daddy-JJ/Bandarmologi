"""Pure-stdlib Streamable HTTP JSON-RPC 2.0 client for Mesinsaham MCP."""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

DEFAULT_MCP_URL = 'https://api.mesinsaham.id/mcp'


def load_local_env(root: Path) -> None:
    """Load key=value pairs from .env.local then .env into os.environ without printing secrets."""
    for name in ('.env.local', '.env'):
        path = root / name
        if not path.is_file():
            continue
        for raw in path.read_text(encoding='utf-8').splitlines():
            line = raw.strip()
            if not line or line.startswith('#') or '=' not in line:
                continue
            key, val = line.split('=', 1)
            key, val = key.strip(), val.strip()
            if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
                val = val[1:-1]
            if key and key not in os.environ:
                os.environ[key] = val


def parse_mcp_body(raw_text: str, content_type: str = '') -> Any:
    trimmed = (raw_text or '').strip()
    if not trimmed:
        return None
    if 'text/event-stream' in content_type or trimmed.startswith(('event:', 'data:')):
        payloads = []
        for line in trimmed.splitlines():
            if not line.startswith('data:'):
                continue
            chunk = line[5:].strip()
            if not chunk or chunk == '[DONE]':
                continue
            try:
                payloads.append(json.loads(chunk))
            except json.JSONDecodeError:
                continue
        return payloads[-1] if payloads else None
    return json.loads(trimmed)


class McpClient:
    """Stateless/Session-aware Streamable HTTP MCP JSON-RPC 2.0 client."""

    def __init__(
        self,
        url: str | None = None,
        api_key: str | None = None,
        timeout: float = 20.0,
    ) -> None:
        self.url = url or os.environ.get('MCP_SERVER_URL') or DEFAULT_MCP_URL
        self.api_key = api_key if api_key is not None else os.environ.get('MCP_API_KEY', '')
        self.timeout = timeout
        self.session_id: str | None = None
        self.initialized = False
        self.calls_made = 0
        self.last_quota: dict[str, Any] = {}

    def _rpc(self, method: str, params: dict[str, Any] | None = None, req_id: int | None = 1) -> tuple[Any, str | None]:
        if not self.api_key:
            raise RuntimeError('MCP_API_KEY belum dikonfigurasi pada environment atau .env.local.')
        body: dict[str, Any] = {'jsonrpc': '2.0', 'method': method}
        if req_id is not None:
            body['id'] = req_id
        if params is not None:
            body['params'] = params
        headers = {
            'Content-Type': 'application/json',
            'Accept': 'application/json, text/event-stream',
            'Authorization': f'Bearer {self.api_key}',
            'User-Agent': 'bandarmology-dashboard/1.0',
        }
        if self.session_id:
            headers['mcp-session-id'] = self.session_id

        data_bytes = json.dumps(body).encode('utf-8')
        last_exc: Exception | None = None
        for attempt in range(2):
            req = Request(self.url, data=data_bytes, headers=headers, method='POST')
            try:
                with urlopen(req, timeout=self.timeout) as resp:
                    raw = resp.read().decode('utf-8')
                    ctype = resp.headers.get('Content-Type', '')
                    sess = resp.headers.get('mcp-session-id') or self.session_id
                    parsed = parse_mcp_body(raw, ctype)
                    if isinstance(parsed, dict) and parsed.get('error'):
                        raise RuntimeError(f"MCP RPC error: {parsed['error'].get('message')}")
                    return (parsed.get('result', parsed) if isinstance(parsed, dict) else parsed), sess
            except HTTPError as err:
                detail = err.read().decode('utf-8', errors='replace')[:240]
                last_exc = RuntimeError(f'MCP HTTP {err.code}: {detail}')
                if err.code < 500 or attempt == 1:
                    raise last_exc from err
            except URLError as err:
                last_exc = RuntimeError(f'MCP network error: {err.reason}')
                if attempt == 1:
                    raise last_exc from err
        raise last_exc or RuntimeError('Gagal menghubungi MCP')

    def ensure_initialized(self) -> None:
        if self.initialized:
            return
        _, sess = self._rpc(
            'initialize',
            {
                'protocolVersion': '2025-03-26',
                'capabilities': {},
                'clientInfo': {'name': 'bandarmology-ingest', 'version': '1.0.0'},
            },
            req_id=1,
        )
        self.session_id = sess
        if self.session_id:
            try:
                self._rpc('notifications/initialized', None, req_id=None)
            except Exception:
                pass
        self.initialized = True

    def call_tool(self, name: str, arguments: dict[str, Any] | None = None) -> Any:
        self.ensure_initialized()
        self.calls_made += 1
        result, _ = self._rpc(
            'tools/call',
            {'name': name, 'arguments': arguments or {}},
            req_id=self.calls_made + 1,
        )
        if isinstance(result, dict) and result.get('isError'):
            content = result.get('content') or []
            msg = content[0].get('text') if content and isinstance(content[0], dict) else str(result)
            raise RuntimeError(f'MCP tool {name} failed: {msg}')
        content = result.get('content') if isinstance(result, dict) else None
        text_item = next((c for c in (content or []) if isinstance(c, dict) and c.get('type') == 'text'), None)
        if not text_item:
            return result
        parsed = json.loads(text_item['text'])
        if isinstance(parsed, dict) and isinstance(parsed.get('meta'), dict):
            self.last_quota = parsed['meta']
        return parsed
