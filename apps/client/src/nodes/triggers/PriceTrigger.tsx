import { Handle, Position } from '@xyflow/react';
import { Crosshair } from 'lucide-react';
import type { PriceTriggerMetadata } from 'common/types';
export function PriceTrigger({ data }: { data: { metadata: PriceTriggerMetadata } }) {
  return <div className="strategy-node strategy-node-trigger"><div className="strategy-node-top"><span className="strategy-node-symbol"><Crosshair size={17}/></span><span>Trigger</span><span className="strategy-node-tag">PRICE</span></div>
    <h3>Price crossing<span className="strategy-market">{data.metadata.asset}/USD</span></h3>
    <div className="strategy-node-value">${data.metadata.price.toLocaleString()}<span>{data.metadata.direction === 'BELOW' ? 'Cross below' : 'Cross above'}</span></div>
    <div className="strategy-node-foot">Fresh market quote required</div><Handle type="source" position={Position.Right} aria-label="Trigger output"/>
  </div>;
}
