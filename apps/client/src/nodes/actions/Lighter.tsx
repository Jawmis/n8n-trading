import { Handle, Position } from '@xyflow/react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import type { TradingMetadata } from 'common/types';
export function Lighter({ data }: { data: { metadata: TradingMetadata } }) {
  const long = data.metadata.type === 'LONG';
  return <div className={`strategy-node ${long ? 'strategy-node-long' : 'strategy-node-short'}`}>
    <div className="strategy-node-top"><span className="strategy-node-symbol">{long ? <ArrowUpRight size={18}/> : <ArrowDownRight size={18}/>}</span><span>Paper trade</span><span className="strategy-node-tag">{data.metadata.reduceOnly ? 'EXIT' : 'ACTION'}</span></div>
    <h3>{data.metadata.reduceOnly ? 'Reduce position' : long ? 'Buy / Long' : 'Sell / Short'}<span className="strategy-market">{data.metadata.symbol}/USD</span></h3>
    <div className="strategy-node-field"><span>Quantity</span><strong>{data.metadata.qty} <small>{data.metadata.symbol}</small></strong></div>
    {data.metadata.price && <div className="strategy-node-field"><span>Guard price</span><strong>${data.metadata.price.toLocaleString()}</strong></div>}
    <div className="strategy-node-foot"><span className="strategy-simulation-dot"/>Simulated execution · Unleveraged</div>
    <Handle type="source" position={Position.Right} aria-label="Trade output"/><Handle type="target" position={Position.Left} aria-label="Trade input"/>
  </div>;
}
