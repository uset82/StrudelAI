import { applyPairedDeckCommand, pairedDeckReceipt, readPairedDecks, revokePairedDecks } from '../../dj/pairedDecks';
import { deckCommandSchema, type DeckDelivery, type DeckReceipt } from './deckProtocol';

/** A reconnect keeps the armed audio moves and unsent receipts of this browser grant. */
export function createPluginDeckRelay() {
    let open = true;
    const received = new Map<string, DeckReceipt>();
    const outgoing = new Map<string, DeckReceipt>();
    const armed = new Set<string>();
    function remember(receipt: DeckReceipt) {
        received.set(receipt.requestId, receipt);
        outgoing.set(receipt.requestId, receipt);
        if (receipt.status === 'armed') armed.add(receipt.requestId);
        else armed.delete(receipt.requestId);
    }
    return {
        snapshot() { return open ? readPairedDecks() ?? undefined : undefined; },
        receive({requestId, command, expiresAt}: DeckDelivery) {
            if (!open) return;
            const known = received.get(requestId);
            if (known) { outgoing.set(requestId, known); return; }
            const parsed = deckCommandSchema.safeParse(command);
            if (!parsed.success) { remember({ requestId, status: 'rejected', reason: 'Unknown DJ control.' }); return; }
            if (Date.now() >= expiresAt) { remember({ requestId, status: 'expired' }); return; }
            remember(applyPairedDeckCommand(requestId, parsed.data));
        },
        ack() {
            for (const id of armed) {
                const current = pairedDeckReceipt(id);
                if (current && current.status !== 'armed') remember(current);
            }
            return outgoing.values().next().value;
        },
        sent(receipt: DeckReceipt) {
            if (outgoing.get(receipt.requestId) === receipt) outgoing.delete(receipt.requestId);
        },
        close() {
            if (!open) return;
            open = false;
            revokePairedDecks();
            received.clear();
            outgoing.clear();
            armed.clear();
        },
    };
}
