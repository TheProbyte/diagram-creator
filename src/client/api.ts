// Small fetch wrapper for the Worker API.
import type { DeletedDiagram, Diagram, DiagramDoc, DiagramSummary, EventInfo, MapConfig, Person, Report, ReportKind, ResourceDef, RoomData, SetupSummary, SharedDiagram, ShareInfo, User } from '../shared/types';

export class ApiError extends Error {
  constructor(public status: number, message: string, public data: any = {}) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown, raw?: BodyInit, contentType?: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(method !== 'GET' ? { 'x-np-app': '1' } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : contentType ? { 'content-type': contentType } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : raw,
    });
  } catch {
    throw new ApiError(0, 'You appear to be offline. Check your internet connection.');
  }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json().catch(() => ({})) : {};
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth') && path !== '/api/me') window.dispatchEvent(new Event('np:signed-out'));
    throw new ApiError(res.status, (data as any).error ?? `Request failed (${res.status}).`, data);
  }
  return data as T;
}

export const api = {
  me: () => call<{ user: User | null; hasSharedWork?: boolean }>('GET', '/api/me'),
  /** `needName` comes back when the email is new; call again with a name to make the account. */
  login: (d: { email: string; name?: string; remember: boolean }) => call<{ user?: User; needName?: boolean; email?: string }>('POST', '/api/auth/login', d),
  tourSeen: () => call('PUT', '/api/me/tour', {}),
  logout: () => call('POST', '/api/auth/logout', {}),

  people: () => call<{ people: Person[] }>('GET', '/api/people'),
  setManager: (id: string, manager: boolean) => call('PUT', `/api/people/${id}/role`, { manager }),

  deletePerson: (id: string) => call('DELETE', `/api/people/${id}`),

  sendReport: (r: { kind: ReportKind; locationId: string | null; message: string }) => call('POST', '/api/reports', r),
  reports: () => call<{ reports: Report[] }>('GET', '/api/reports'),
  openReports: () => call<{ open: number }>('GET', '/api/reports/open'),
  setReportDone: (id: string, done: boolean) => call('PUT', `/api/reports/${id}/done`, { done }),
  deleteReport: (id: string) => call('DELETE', `/api/reports/${id}`),

  locations: () => call<{ locations: Record<string, { available: boolean; thumbUrl: string | null }> }>('GET', '/api/locations'),
  room: (id: string) => call<RoomData>('GET', `/api/rooms/${id}`),
  saveMap: (id: string, m: Pick<MapConfig, 'pxPerFoot' | 'calibrated' | 'crop' | 'zones'>) => call<{ configVersion: number }>('PUT', `/api/rooms/${id}/map`, m),
  uploadMap: (id: string, form: FormData) => call<{ configVersion: number }>('POST', `/api/rooms/${id}/map-image`, undefined, form),
  revertMap: (id: string) => call('DELETE', `/api/rooms/${id}/map-image`),
  createResource: (roomId: string, r: Partial<ResourceDef>) => call<{ resource: ResourceDef }>('POST', `/api/rooms/${roomId}/resources`, r),
  updateResource: (roomId: string, r: ResourceDef) => call<{ resource: ResourceDef }>('PUT', `/api/rooms/${roomId}/resources/${encodeURIComponent(r.id)}`, r),
  deleteResource: (roomId: string, rid: string) => call('DELETE', `/api/rooms/${roomId}/resources/${encodeURIComponent(rid)}`),
  snapshots: (roomId: string) => call<{ snapshots: { id: string; name: string; createdAt: number }[] }>('GET', `/api/rooms/${roomId}/snapshots`),
  saveSnapshot: (roomId: string, name: string) => call('POST', `/api/rooms/${roomId}/snapshots`, { name }),
  restoreSnapshot: (roomId: string, sid: string) => call('POST', `/api/rooms/${roomId}/snapshots/${sid}/restore`, {}),
  deleteSnapshot: (roomId: string, sid: string) => call('DELETE', `/api/rooms/${roomId}/snapshots/${sid}`),

  diagrams: () => call<{ diagrams: DiagramSummary[] }>('GET', '/api/diagrams'),
  diagram: (id: string) => call<{ diagram: Diagram }>('GET', `/api/diagrams/${id}`),
  createDiagram: (d: { name?: string; locationId: string; event: EventInfo; doc?: DiagramDoc }) => call<{ diagram: Diagram }>('POST', '/api/diagrams', d),
  saveDiagram: (id: string, d: { name: string; event: EventInfo; doc: DiagramDoc; version: number; force?: boolean }) =>
    call<{ version: number; updatedAt: number }>('PUT', `/api/diagrams/${id}`, d),
  renameDiagram: (id: string, name: string) => call<{ version: number }>('PATCH', `/api/diagrams/${id}`, { name }),
  duplicateDiagram: (id: string) => call<{ diagram: DiagramSummary }>('POST', `/api/diagrams/${id}/duplicate`, {}),
  deleteDiagram: (id: string) => call('DELETE', `/api/diagrams/${id}`),
  share: (id: string) => call<ShareInfo>('GET', `/api/diagrams/${id}/share`),
  setShare: (id: string, copies: boolean) => call<ShareInfo>('PUT', `/api/diagrams/${id}/share`, { copies }),
  stopSharing: (id: string) => call('DELETE', `/api/diagrams/${id}/share`),
  shared: (token: string) => call<SharedDiagram>('GET', `/api/shared/${token}`),
  copyShared: (token: string) => call<{ id: string }>('POST', `/api/shared/${token}/copy`, {}),

  setups: () => call<{ setups: SetupSummary[] }>('GET', '/api/setups'),
  setup: (id: string) => call<{ name: string; locationId: string; event: EventInfo; doc: DiagramDoc }>('GET', `/api/setups/${id}`),
  saveSetup: (d: { diagramId: string; name: string; replace?: boolean }) => call<{ setup: SetupSummary }>('POST', '/api/setups', d),
  moveSetup: (id: string, doc: DiagramDoc) => call('PUT', `/api/setups/${id}/doc`, { doc }),
  saveSetupThumb: (id: string, blob: Blob) => call('PUT', `/api/setups/${id}/thumb`, undefined, blob, 'image/jpeg'),
  renameSetup: (id: string, name: string) => call('PATCH', `/api/setups/${id}`, { name }),
  deleteSetup: (id: string) => call('DELETE', `/api/setups/${id}`),

  trash: () => call<{ diagrams: DeletedDiagram[] }>('GET', '/api/trash'),
  restoreDiagram: (id: string) => call('POST', `/api/trash/${id}/restore`, {}),
  deleteForever: (id: string) => call('DELETE', `/api/trash/${id}`),
  saveThumb: (id: string, blob: Blob) => call<{ thumbVersion: number }>('PUT', `/api/diagrams/${id}/thumb`, undefined, blob, 'image/jpeg'),
};
