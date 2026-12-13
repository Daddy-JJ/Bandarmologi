"""Build a concise 3-ticker PDF-ready JSON report from current engine output."""
from __future__ import annotations
import json
from pathlib import Path
from datetime import datetime, timezone, timedelta

ROOT=Path(__file__).resolve().parents[1]
DATA=ROOT/'data/adimology.json'
OUT=ROOT/'cache'/'bandar-report-untr-unvr-vktr.json'

def rp(x): return None if x is None else f"{x:,.0f}"
def pct(x): return None if x is None else f"{x:.2f}%"

def main():
 d=json.loads(DATA.read_text(encoding='utf-8'))
 by={x['ticker']:x for x in d['tickers']}
 stocks=[]
 for t in ['UNTR','UNVR','VKTR']:
  r=by[t]; lead=r['campaign']['leader'] or {}; tg=r['targets']; hr=r.get('hitRate') or {}; bs=r['brokerStrength']
  stocks.append({
   'ticker':t,'close':rp(r['lastClose']),'atr14':rp(r['atr14']),'verdict':r['verdict'],
   'leader':lead.get('brokerCode'),'leader_name':lead.get('brokerName'),'net_cost':rp(lead.get('netCost')),
   'candidate':(r['campaign'].get('leaderCandidate') or {}).get('brokerCode'),
   'net_value_idr':lead.get('netValue'),'net_lot':lead.get('netLot'),
   'median_mae_pct':hr.get('medianMaePct'),'flow_phase':r.get('flowPhase'),
   'leader_share':pct(r['leaderShare']*100) if r['leaderShare'] is not None else None,'r1':rp(tg.get('R1')),'max':rp(tg.get('MAX')),
   'up_r1':pct(tg.get('upsideR1Pct')),'up_max':pct(tg.get('upsideMaxPct')),
   'cost_gap':pct(tg.get('costGapPct')),'flags':', '.join(r['flags']) or 'Tidak ada',
   'tilt':f"{bs['netTilt']:+.4f}",'tilt_label':bs['tiltLabel'],
   'top1_buy':', '.join(x['brokerCode'] for x in bs['buyers']['top1']['brokers']) or '—',
   'top1_sell':', '.join(x['brokerCode'] for x in bs['sellers']['top1']['brokers']) or '—',
   'top3_buy':', '.join(x['brokerCode'] for x in bs['buyers']['top3']['brokers']) or '—',
   'top3_sell':', '.join(x['brokerCode'] for x in bs['sellers']['top3']['brokers']) or '—',
   'top5_buy':', '.join(x['brokerCode'] for x in bs['buyers']['top5']['brokers']) or '—',
   'top5_sell':', '.join(x['brokerCode'] for x in bs['sellers']['top5']['brokers']) or '—',
   'hit_r1':pct(hr.get('hitRateR1')),'hit_max':pct(hr.get('hitRateMax')),'hit_n':str(hr.get('sampleSize') or 0),
   'avg_days':str(hr.get('avgDaysToR1') or '—')
  })
 payload={'title':'IDX Bandar Intelligence — UNTR / UNVR / VKTR','as_of':d['dataAsOf'],'rules_version':d['rulesVersion'],'window':d['window'],'horizon':d['horizon'],'stocks':stocks,
   'summary':'Target engine bersifat filter defensif, bukan trigger entry. Broker code adalah metadata perantara, bukan beneficial owner.','risk':'Tidak ada stop loss/entry yang dihitung dari engine ini; jangan memperlakukan R1/MAX sebagai rekomendasi beli.'}
 OUT.parent.mkdir(parents=True,exist_ok=True); OUT.write_text(json.dumps(payload,ensure_ascii=False,indent=2),encoding='utf-8'); print(OUT)
if __name__=='__main__': main()
