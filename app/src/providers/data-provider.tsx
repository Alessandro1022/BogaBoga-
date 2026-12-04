// Loads the catalogue + the user's profile and jobs, and keeps them live via
// Supabase Realtime. Re-syncs whenever the app returns to the foreground.
import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState } from 'react-native';

import { supabase } from '@/lib/supabase';
import { JOB_COLUMNS, type JobListItem, type Preset, type Product, type Profile } from '@/types/db';

import { useAuth } from './auth-provider';

type DataState = {
  profile: Profile | null;
  presets: Preset[];
  products: Product[];
  jobs: JobListItem[];
  loading: boolean;
  refresh: () => Promise<void>;
  upsertJob: (job: Partial<JobListItem> & { id: string }) => void;
  removeJob: (id: string) => void;
  presetById: (id: string) => Preset | undefined;
};

const DataContext = createContext<DataState | null>(null);

function sortJobs(list: JobListItem[]): JobListItem[] {
  return [...list].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

/** Remounts per user, so signing out/in never leaks the previous user's data. */
export function DataProvider({ children }: PropsWithChildren) {
  const { userId } = useAuth();
  return (
    <UserDataProvider key={userId ?? 'signed-out'} userId={userId}>
      {children}
    </UserDataProvider>
  );
}

function UserDataProvider({ userId, children }: PropsWithChildren<{ userId: string | null }>) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [jobs, setJobs] = useState<JobListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const loadingRef = useRef(false);

  const refresh = useCallback(async () => {
    if (!userId || loadingRef.current) return;
    loadingRef.current = true;
    try {
      const [profileRes, presetsRes, productsRes, jobsRes] = await Promise.all([
        supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
        supabase.from('presets').select('*').eq('is_active', true).order('sort_order'),
        supabase.from('products').select('*').eq('is_active', true).order('sort_order'),
        supabase
          .from('jobs')
          .select(JOB_COLUMNS)
          .eq('user_id', userId)
          .order('created_at', { ascending: false })
          .limit(100),
      ]);
      if (profileRes.data) setProfile(profileRes.data);
      if (presetsRes.data) setPresets(presetsRes.data);
      if (productsRes.data) setProducts(productsRes.data);
      if (jobsRes.data) setJobs(jobsRes.data as JobListItem[]);
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, [userId]);

  // initial load + realtime
  useEffect(() => {
    if (!userId) return;
    void refresh();

    const channel = supabase
      .channel(`user-${userId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'jobs', filter: `user_id=eq.${userId}` },
        (payload) => {
          if (payload.eventType === 'DELETE') {
            const id = (payload.old as { id?: string }).id;
            if (id) setJobs((prev) => prev.filter((j) => j.id !== id));
            return;
          }
          const row = payload.new as JobListItem;
          setJobs((prev) => {
            const exists = prev.some((j) => j.id === row.id);
            const next = exists ? prev.map((j) => (j.id === row.id ? { ...j, ...row } : j)) : [row, ...prev];
            return sortJobs(next);
          });
        },
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'profiles', filter: `id=eq.${userId}` },
        (payload) => setProfile(payload.new as Profile),
      )
      .subscribe();

    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });

    return () => {
      appState.remove();
      void supabase.removeChannel(channel);
    };
  }, [userId, refresh]);

  const upsertJob = useCallback((job: Partial<JobListItem> & { id: string }) => {
    setJobs((prev) => {
      const existing = prev.find((j) => j.id === job.id);
      const merged = { ...(existing ?? ({} as JobListItem)), ...job } as JobListItem;
      return sortJobs(existing ? prev.map((j) => (j.id === job.id ? merged : j)) : [merged, ...prev]);
    });
  }, []);

  const removeJob = useCallback((id: string) => {
    setJobs((prev) => prev.filter((j) => j.id !== id));
  }, []);

  const presetById = useCallback((id: string) => presets.find((p) => p.id === id), [presets]);

  const value = useMemo<DataState>(
    () => ({ profile, presets, products, jobs, loading, refresh, upsertJob, removeJob, presetById }),
    [profile, presets, products, jobs, loading, refresh, upsertJob, removeJob, presetById],
  );

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

export function useData(): DataState {
  const ctx = useContext(DataContext);
  if (!ctx) throw new Error('useData must be used inside <DataProvider>');
  return ctx;
}
