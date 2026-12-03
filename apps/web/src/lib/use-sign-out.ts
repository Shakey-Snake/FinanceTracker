import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { clearOfflineCache } from './pwa';
import { keys } from './queries';

/** Signs out, then drops everything cached on this device so the next person sees none of it. */
export function useSignOut() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await api.logout();
      await clearOfflineCache();
    },
    onSettled: async () => {
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== keys.auth[0] });
      await qc.invalidateQueries({ queryKey: keys.auth });
    },
  });
}
