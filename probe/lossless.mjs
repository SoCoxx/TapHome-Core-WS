// Guard for rule writes: a rule may be rewritten or deleted only when this client can read it completely,
// i.e. decoding and re-encoding the live bytes gives the same bytes. Otherwise a write (or an undo) built
// from the decoded rule would silently drop whatever the schema or decoder missed. The Core version check
// (session.mjs requireTested) does not catch this: it compares version numbers only.
import { makeDecoder, makeEncoder } from './schema.mjs';

export function readsLosslessly(schema, bytes, cls = 'TriggerModel') {
  try {
    const dec = makeDecoder(schema), enc = makeEncoder(schema);
    return enc.message(dec.message(bytes, cls), cls).equals(bytes);
  } catch { return false; }
}

export const LOSSY = 'this client cannot read the rule completely (decoding and re-encoding it gives different bytes), '
  + 'so it is not changed here; edit it in the TapHome app';
