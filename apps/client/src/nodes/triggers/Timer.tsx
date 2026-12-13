import { Handle, Position } from '@xyflow/react';
import { Clock3, Repeat2 } from 'lucide-react';
import type { TimerNodeMetadata } from 'common/types';
export function Timer({ data }: { data: { metadata: TimerNodeMetadata } }) {
  return <div className="strategy-node strategy-node-trigger">
    <div className="strategy-node-top"><span className="strategy-node-symbol"><Clock3 size={17}/></span><span>Trigger</span><span className="strategy-node-tag">01</span></div>
    <h3>Time interval</h3><div className="strategy-node-value">{data.metadata.time}<span>seconds</span></div>
    <div className="strategy-node-foot"><Repeat2 size={12}/>{data.metadata.maxRuns ? `Up to ${data.metadata.maxRuns} successful runs` : 'Repeats until paused'}</div>
    <Handle type="source" position={Position.Right} aria-label="Trigger output"/>
  </div>;
}
