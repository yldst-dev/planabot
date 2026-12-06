import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api } from "@/lib/api"
import type { Changes } from "@/lib/types"
import { useChanges } from "@/stores/changes"
import { useRecovery } from "@/stores/recovery"

export const queryKeys = {
  session: ["session"] as const,
  overview: ["overview"] as const,
  settings: ["settings"] as const,
  openrouterModels: ["openrouter-models"] as const,
}

export function useSession() {
  return useQuery({ queryKey: queryKeys.session, queryFn: api.session, retry: false })
}

export function useOverview() {
  return useQuery({ queryKey: queryKeys.overview, queryFn: () => api.overview(), refetchInterval: 30_000 })
}

export function useSettings() {
  return useQuery({ queryKey: queryKeys.settings, queryFn: api.settings })
}

export function useOpenRouterModels(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.openrouterModels,
    queryFn: () => api.openrouterModels(false),
    enabled,
    staleTime: 10 * 60 * 1000,
  })
}

export function useRefreshOpenRouterModels() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.openrouterModels(true),
    onSuccess: (data) => {
      client.setQueryData(queryKeys.openrouterModels, data)
    },
  })
}

export function useLogin() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: api.login,
    onSuccess: () => client.invalidateQueries(),
  })
}

export function useSetup() {
  const show = useRecovery((state) => state.show)
  return useMutation({
    mutationFn: ({ setupCode, password }: { setupCode: string; password: string }) => api.setup(setupCode, password),
    onSuccess: (data) => show(data.recovery_code, "setup"),
  })
}

export function useRecover() {
  const show = useRecovery((state) => state.show)
  return useMutation({
    mutationFn: ({ recoveryCode, password }: { recoveryCode: string; password: string }) =>
      api.recover(recoveryCode, password),
    onSuccess: (data) => show(data.recovery_code, "recover"),
  })
}

export function useChangePassword() {
  return useMutation({
    mutationFn: ({ currentPassword, password }: { currentPassword: string; password: string }) =>
      api.changePassword(currentPassword, password),
  })
}

export function useRegenerateRecovery() {
  return useMutation({ mutationFn: api.regenerateRecovery })
}

export function useLogout() {
  const client = useQueryClient()
  const clear = useChanges((state) => state.clear)
  return useMutation({
    mutationFn: api.logout,
    onSettled: () => {
      clear()
      client.removeQueries({ queryKey: queryKeys.overview })
      client.removeQueries({ queryKey: queryKeys.settings })
      client.removeQueries({ queryKey: queryKeys.openrouterModels })
      client.setQueryData(queryKeys.session, { enabled: true, configured: true, authenticated: false })
    },
  })
}

export function useImportEnv() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: api.importEnv,
    onSuccess: (data) => {
      client.setQueryData(queryKeys.settings, data.settings)
      return client.invalidateQueries({ queryKey: queryKeys.overview })
    },
  })
}

export function useSave() {
  const client = useQueryClient()
  const send = useChanges((state) => state.send)
  const settle = useChanges((state) => state.settle)
  const release = useChanges((state) => state.release)
  return useMutation({
    mutationFn: (changes: Changes) => api.save(changes),
    onMutate: send,
    onError: (_error, changes) => {
      void client
        .fetchQuery({ queryKey: queryKeys.settings, queryFn: api.settings, staleTime: 0, retry: false })
        .then((data) => release(changes, data.fields), () => release(changes, []))
    },
    onSuccess: (data, changes) => {
      settle(changes)
      client.setQueryData(queryKeys.settings, data)
      return client.invalidateQueries({ queryKey: queryKeys.overview })
    },
  })
}
