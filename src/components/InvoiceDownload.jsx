import { useState } from 'react';
import { downloadInvoice } from '../api/invoice.api';

export default function InvoiceDownload({ kind, id }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const download = async () => {
    setBusy(true);
    setError(false);
    try { await downloadInvoice(kind, id); }
    catch { setError(true); }
    finally { setBusy(false); }
  };
  return <span className="inline-flex flex-wrap items-center gap-2">
    <button type="button" disabled={busy} onClick={download} className="rounded-xl bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-900 disabled:opacity-50">{busy ? 'Downloading…' : 'Invoice PDF'}</button>
    {error && <span role="alert" className="text-xs text-red-700">Could not download invoice. Try again.</span>}
  </span>;
}
