import type { NodeKind, NodeMetadata } from "./CreateWorkflow";
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
    Sheet,
    SheetContent,
    SheetDescription,
    SheetFooter,
    SheetHeader,
    SheetTitle,
} from "@/components/ui/sheet";

import {
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import { useEffect, useState } from "react";
import type { PriceTriggerMetadata, TimerNodeMetadata } from "common/types";
import { validateEditorNode } from "@/lib/editor-validation";





const SUPPORTED_TRIGGERS = [{
    id: "timer",
    title: "Timer",
    description: "Run this trigger every x seconds/minutes."
}, {
    id: "price-trigger",
    title: "Price crossing",
    description: "Start when the selected market crosses a price level."
}]


export const TriggerSheet = ({
    onSelect,
    onClose,
    initialKind,
    initialMetadata,
    selectedAsset,
}: {
    onSelect: (kind: NodeKind, metadata: NodeMetadata) => void,
    onClose?: () => void,
    initialKind?: NodeKind,
    initialMetadata?: Partial<PriceTriggerMetadata & TimerNodeMetadata>,
    selectedAsset?: PriceTriggerMetadata['asset'],
}
) => {
    const activeAsset = selectedAsset ?? 'BTC';
    const [metadeta, setMetadata] = useState<Partial<PriceTriggerMetadata & TimerNodeMetadata>>(initialMetadata ?? {
        time: 3600
    });
    const [selectedTrigger, setSelectedTrigger] = useState(initialKind ?? SUPPORTED_TRIGGERS[0].id);
    const [validationError, setValidationError] = useState<string | null>(null);
    useEffect(() => {
        if (selectedTrigger === 'price-trigger') setMetadata((current) => ({ ...current, asset: activeAsset }));
    }, [activeAsset, selectedTrigger]);
    return <Sheet open={true} onOpenChange={(open) => { if (!open) onClose?.(); }}>

        <SheetContent className="sm:max-w-md">
            <SheetHeader>
                <SheetTitle className="text-xl font-semibold">Select Trigger</SheetTitle>
                <SheetDescription className="text-sm text-muted-foreground">
                    Timer and price triggers use the local simulator. Price thresholds compare against Kraken's last traded spot price.
                </SheetDescription>
            </SheetHeader>
            <div className="mt-6 space-y-4">
                <div className="space-y-2">
                    <div className="text-sm font-medium">Trigger Type</div>
                    <Select value={selectedTrigger} onValueChange={(value) => { setSelectedTrigger(value); setMetadata(value === 'timer' ? { time: 3600 } : { asset: activeAsset, direction: 'ABOVE' }); }}>
                        <SelectTrigger className="w-full">
                            <SelectValue placeholder="Trigger" />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectGroup>
                                {SUPPORTED_TRIGGERS.map(({ id, title }) =>
                                    <SelectItem key={id} value={id}>{title}</SelectItem>
                                )}
                            </SelectGroup>
                        </SelectContent>
                    </Select>
                </div>
                {selectedTrigger === "timer" && <div className="space-y-2 rounded-lg border border-border p-4">
                    <div className="text-sm font-medium">Number of seconds</div>
                     <Input type="number" min="0.000001" step="any" value={metadeta.time ?? ""} onChange={(e) => setMetadata((metadeta) => ({
                            ...metadeta,
                            time : Number(e.target.value)
                        }))}></Input>
                    <div className="pt-3 text-sm font-medium">Maximum successful runs (optional)</div>
                    <Input aria-label="Maximum successful runs" type="number" min="1" max="100" step="1" value={metadeta.maxRuns ?? ""} onChange={(event) => setMetadata((current) => ({ ...current, maxRuns: event.target.value === '' ? undefined : Number(event.target.value) }))} />
                    <p className="text-xs text-muted-foreground">Automatically pause after this many successful runs. Leave blank to repeat until paused.</p>
                </div>
                }
                {selectedTrigger === "price-trigger" && <div className="space-y-4 rounded-lg border border-border p-4">
                    <div className="space-y-2">
                        <div className="text-sm font-medium">Trigger price (USD)</div>
                        <Input aria-label="Trigger price" type="number" min="0.000001" step="any" value={metadeta.price ?? ""} onChange={(e) => setMetadata((m) => ({
                            ...m,
                            price: Number(e.target.value)
                        }))}></Input>
                    </div>
                    <div className="space-y-2">
                        <div className="text-sm font-medium">Market</div>
                        <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm">{activeAsset} <span className="text-xs text-muted-foreground">Follows chart selection</span></div>
                    </div>
                    <div className="space-y-2">
                        <div className="text-sm font-medium">Crossing direction</div>
                        <Select value={metadeta.direction ?? 'ABOVE'} onValueChange={(value) => setMetadata((current) => ({ ...current, direction: value as PriceTriggerMetadata['direction'] }))}>
                            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                            <SelectContent><SelectGroup><SelectItem value="ABOVE">Cross above</SelectItem><SelectItem value="BELOW">Cross below</SelectItem></SelectGroup></SelectContent>
                        </Select>
                    </div>
                </div>}
            </div>
            <SheetFooter className="mt-6">
                <Button onClick={() => {
                    const metadata = selectedTrigger === 'timer'
                        ? { time: metadeta.time, ...(metadeta.maxRuns !== undefined ? { maxRuns: metadeta.maxRuns } : {}) }
                        : { asset: activeAsset, price: metadeta.price, direction: metadeta.direction ?? 'ABOVE', ...(metadeta.decimals !== undefined ? { decimals: metadeta.decimals } : {}) };
                    const error = validateEditorNode(selectedTrigger as NodeKind, metadata as NodeMetadata);
                    setValidationError(error);
                    if (error) return;
                    onSelect(selectedTrigger as NodeKind, metadata as NodeMetadata);
                }} type="submit" className="w-full">{initialKind ? "Update Trigger" : "Create Trigger"}</Button>
                {validationError && <p role="alert" className="text-sm text-red-600">{validationError}</p>}

            </SheetFooter>
        </SheetContent>
    </Sheet>

}
