import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { AnyCommand } from '@shared/schemas';
import type { CommandResult, ErrorCode } from '@shared/types';
import { api, ApiError, errorMessage } from './api';
import { newKey } from './keys';

/** Send an admin command over HTTP (same authoritative command path as sockets). */
export async function sendAdminCommand(auctionId: string, command: AnyCommand, opts: { expectedVersion?: number; idempotencyKey?: string } = {}): Promise<CommandResult> {
  try {
    return await api.post<CommandResult>(`/api/admin/auctions/${auctionId}/commands`, { idempotencyKey: opts.idempotencyKey ?? newKey(), expectedVersion: opts.expectedVersion, command });
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      return { ok: false, version: 0, error: { code: err.code as ErrorCode, message: err.message, reason: err.reason } };
    }
    throw err;
  }
}

export function useAdminMutation<TVars, TResult = unknown>(fn: (v: TVars) => Promise<TResult>, opts: { success?: string | ((r: TResult) => string); invalidate?: unknown[][] } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => {
      if (opts.success) toast.success(typeof opts.success === 'function' ? opts.success(r) : opts.success);
      for (const k of opts.invalidate ?? []) void qc.invalidateQueries({ queryKey: k });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

export function commandToast(r: CommandResult, success: string) {
  if (r.ok) toast.success(success);
  else toast.error(r.error?.message ?? 'Command rejected');
  return r.ok;
}
