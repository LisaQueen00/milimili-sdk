import { SQLiteStore } from "../typescript/dist/index.js";
const store = new SQLiteStore(process.env.SDK4_DB);
const pending = store.pendingOutgoing();
console.log(JSON.stringify({ pending: pending.length, preserved: pending.every((item) => item.message.clientMessageId && item.message.envelope?.ciphertext) }));
process.send?.({ pending: pending.length, preserved: pending.every((item) => item.message.clientMessageId && item.message.envelope?.ciphertext) });
store.close();
