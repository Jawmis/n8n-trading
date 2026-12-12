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
import { useState } from "react";
import { SUPPORTED_ASSETS } from "common/types";
import type { PriceTriggerMetadata, TimerNodeMetadata, TradingMetadata } from "common/types";
import { validateEditorNode } from "@/lib/editor-validation";





const SUPPORTED_ACTIONS = [{
    id: "lighter",
    title: "Paper trade",
    description: "Simulate a spot market order using Kraken quotes."
}];

export const ActionSheet = ({
    onSelect,
    onClose,
    initialMetadata,
}: {
    onSelect: (kind: NodeKind, metadata: NodeMetadata, credentialId?: string) => void,
    onClose?: () => void,
    initialMetadata?: Partial<TradingMetadata & PriceTriggerMetadata & TimerNodeMetadata>,
}
) => {
    const [metadeta, setMetadata] = useState<Partial<TradingMetadata & PriceTriggerMetadata & TimerNodeMetadata>>(initialMetadata ?? {});
    const [selectedAction, setSelectedAction] = useState(SUPPORTED_ACTIONS[0].id);
    const [validationError, setValidationError] = useState<string | null>(null);
    return <Sheet open={true} onOpenChange={(open) => {
        if (!open) onClose?.();
    }}>

        <SheetContent className="sm:max-w-md">
            <SheetHeader>
                <SheetTitle className="text-xl font-semibold">Select Action</SheetTitle>
                <SheetDescription className="text-sm text-muted-foreground">
                    Configure a simulated, unleveraged spot trade. No broker order will be sent.
                </SheetDescription>
            </SheetHeader>
            <div className="mt-6 space-y-4">
                <div className="space-y-2">
                    <div className="text-sm font-medium">Action Type</div>
                    <Select value={selectedAction} onValueChange={(value) => setSelectedAction(value)}>
                        <SelectTrigger className="w-full">
                            <SelectValue placeholder="Trigger" />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectGroup>
                                {SUPPORTED_ACTIONS.map(({ id, title }) => <>
                                    <SelectItem key={id} value={id}>{title}</SelectItem>
                                    {/* <SelectLabel>{description}</SelectLabel> */}
                                </>)}
                            </SelectGroup>
                        </SelectContent>
                    </Select>
                </div>
                {selectedAction === "lighter" && <div className="space-y-4 rounded-lg border border-border p-4">
                    <div className="space-y-2">
                        <div className="text-sm font-medium">Type</div>
                        <Select value={metadeta.type} onValueChange={(value) => setMetadata((metadeta) => ({
                                    ...metadeta,
                                    type: value as TradingMetadata["type"]
                        }))}>
                            <SelectTrigger className="w-full">
                                <SelectValue placeholder="Select an asset." />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectGroup>

                                        <SelectItem  value={"LONG"}>LONG</SelectItem>
                                        <SelectItem  value={"SHORT"}>SHORT</SelectItem>

                                 
                                </SelectGroup>
                            </SelectContent>
                        </Select>
                    </div>
                    
                    <div className="space-y-2">
                        <div className="text-sm font-medium">Symbol</div>
                        <Select value={metadeta?.symbol} onValueChange={(value) => setMetadata((metadeta) => ({
                                    ...metadeta,
                                    symbol: value
                        }))}>
                            <SelectTrigger className="w-full">
                                <SelectValue placeholder="Select an asset(symbol)." />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectGroup>
                                    {SUPPORTED_ASSETS.map(asset => <SelectItem key={asset} value={asset}>{asset}
                                    </SelectItem>)
                                    }

                                 
                                </SelectGroup>
                            </SelectContent>
                        </Select>
                    </div>

                    <div className="space-y-2">
                        <div className="text-sm font-medium">Qty</div>
                        <Input type="number" min="0.00000001" step="any" value={metadeta.qty ?? ""} onChange={(e) => setMetadata((metadeta) => ({
                            ...metadeta,
                            qty : Number(e.target.value)
                        }))}></Input>
                    </div>
                    <div className="space-y-2">
                        <div className="text-sm font-medium">Guard price (optional)</div>
                        <p className="text-xs text-muted-foreground">LONG rejects fills above this price; SHORT rejects fills below it.</p>
                        <Input type="number" min="0.000001" step="any" value={metadeta.price ?? ""} onChange={(e) => setMetadata((current) => ({ ...current, price: e.target.value ? Number(e.target.value) : undefined }))} />
                    </div>
                    <label className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={metadeta.reduceOnly === true} onChange={(e) => setMetadata((current) => ({ ...current, reduceOnly: e.target.checked }))} />
                        Reduce-only order
                    </label>
                </div>
                }
            </div>
            <SheetFooter className="mt-6">
                <Button onClick={() => {
                            const error = validateEditorNode(selectedAction as NodeKind, metadeta as NodeMetadata);
                            setValidationError(error);
                            if (error) return;
                            onSelect(
                        selectedAction as NodeKind,
                        metadeta as NodeMetadata,
                    )
                        }} type="submit" className="w-full">{initialMetadata ? "Update Action" : "Create Action"}</Button>
                    {validationError && <p role="alert" className="text-sm text-red-600">{validationError}</p>}

            </SheetFooter>
        </SheetContent>
    </Sheet>
 
}
