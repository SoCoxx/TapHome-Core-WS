// Guard for rule writes: a rule may be rewritten or deleted only when this client can read it completely,
// i.e. decoding and re-encoding the live bytes gives the same bytes. Otherwise a write built from
// the decoded rule could drop what the schema or decoder missed. The strict encoder refuses most such rules already;
// this also catches what gets lost without a trace. The Core version check (session.mjs requireTested) compares version
// numbers only.
import { makeDecoder, makeEncoder } from './schema.mjs';

export function readsLosslessly(schema, bytes, cls = 'TriggerModel') {
  try {
    const dec = makeDecoder(schema), enc = makeEncoder(schema);
    return enc.message(dec.message(bytes, cls), cls).equals(bytes);
  } catch { return false; }
}

export const LOSSY = 'this client cannot read the rule completely (decoding and re-encoding it gives different bytes), '
  + 'so it is not changed here; edit it in the TapHome app';
