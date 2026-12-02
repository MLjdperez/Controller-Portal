'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requirePermission } from '@/lib/auth';
import { db } from '@/lib/db';
import { refreshFromSnowflake } from '@/lib/kpi/refresh';
import { importAdp } from '@/lib/kpi/adp';
import { importBundle } from '@/lib/kpi/bundle';

export async function refreshKpisAction() {
  const s = await requirePermission('REFRESH_KPIS');
  const r = await refreshFromSnowflake(db, { userId: s.id });
  revalidatePath('/', 'layout');
  if (!r.ok) redirect(`/admin/kpi-data?error=${r.error}`);
  const failed = r.results.filter(x => x.status === 'FAILED').length;
  redirect(`/admin/kpi-data?refreshed=${r.results.length - failed}.${failed}`);
}

export async function uploadAdpAction(form: FormData) {
  const s = await requirePermission('REFRESH_KPIS');
  const files = form.getAll('files').filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) redirect('/admin/kpi-data?error=EMPTY');
  const r = await importAdp(db, await Promise.all(files.map(async f => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))),
    { userId: s.id });
  revalidatePath('/', 'layout');
  redirect(r.ok
    ? `/admin/kpi-data?adp=${r.employees}&from=${r.hoursFrom ?? ''}&to=${r.hoursTo ?? ''}`
    : `/admin/kpi-data?error=${r.error}`);
}

export async function uploadBundleAction(form: FormData) {
  const s = await requirePermission('REFRESH_KPIS');
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) redirect('/admin/kpi-data?error=EMPTY');
  const r = await importBundle(db, { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }, { userId: s.id });
  revalidatePath('/', 'layout');
  if (!r.ok) redirect(`/admin/kpi-data?error=${r.error}`);
  const q = new URLSearchParams({ bundle: String(r.loaded.length), at: r.exportedAt.toISOString(), missing: r.missing.join(', ') });
  redirect(`/admin/kpi-data?${q.toString()}`);
}
