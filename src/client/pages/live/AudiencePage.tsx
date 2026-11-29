import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { isRevealHighlight } from '@shared/sync';
import { useParams, useSearchParams } from 'react-router';
import { Maximize, Minimize, Users, Volume2 } from 'lucide-react';
import type { LiveSnapshot } from '@shared/types';
import { api, ApiError, errorMessage } from '../../lib/api';
import { audio, useAudioState } from '../../lib/audio';
import { playEffect, useAudioSync } from '../../lib/effects';
import { useCountdown, useLiveAuction, useRosters, useStartCountdown } from '../../lib/live';
import { ProjectorView } from '../../components/projector';
import { SoundControls } from '../../components/live-widgets';
import { Wordmark } from '../../components/brand';
import { Button, Card, ErrorNote, Field, Input, LoadingBlock } from '../../components/ui';

type Access = { state: 'opening' } | { state: 'pin'; error?: string } | { state: 'invalid'; message: string } | { state: 'ok'; auctionId: string };

export default function AudiencePage() {
  const { token = '' } = useParams();
  const [params] = useSearchParams();
  const projector = params.get('projector') === '1';
  const [access, setAccess] = useState<Access>({ state: 'opening' });

  useEffect(() => {
    audio.setScope(projector ? 'projector' : 'audience');
  }, [projector]);

  const open = useCallback(
    async (pin?: string) => {
      try {
        const r = await api.post<{ auctionId: string }>('/api/public/access', { token, pin });
        setAccess({ state: 'ok', auctionId: r.auctionId });
      } catch (e) {
        if (e instanceof ApiError && e.code === 'PIN_REQUIRED') setAccess({ state: 'pin', error: pin ? e.message : undefined });
        else setAccess({ state: 'invalid', message: errorMessage(e) });
      }
    },
    [token],
  );
  useEffect(() => {
    void open();
  }, [open]);

  if (access.state === 'opening') return <Centered><LoadingBlock label="Opening the live auction…" /></Centered>;
  if (access.state === 'invalid') return <Centered><Card className="p-6"><h1 className="text-xl font-bold text-white">Link not available</h1><p className="mt-2 text-slate-300">{access.message}</p></Card></Centered>;
  if (access.state === 'pin') return <PinForm error={access.error} onSubmit={(pin) => void open(pin)} />;
  return <LiveAudience auctionId={access.auctionId} projector={projector} onLost={() => setAccess({ state: 'invalid', message: 'This audience link was changed or revoked by the organiser. Ask for the new link.' })} />;
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <main className="stadium grid min-h-screen place-items-center p-4">
      <div className="w-full max-w-md space-y-6">
        <div className="flex justify-center"><Wordmark /></div>
        {children}
      </div>
    </main>
  );
}

function PinForm({ error, onSubmit }: { error?: string; onSubmit: (pin: string) => void }) {
  const [pin, setPin] = useState('');
  return (
    <Centered>
      <Card className="p-6">
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(pin); }} className="space-y-4">
          <h1 className="text-xl font-bold text-white">Enter the event PIN</h1>
          <Field label="PIN" htmlFor="pin" hint="Shown by the organiser in the room.">
            <Input id="pin" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} autoFocus />
          </Field>
          {error && <ErrorNote>{error}</ErrorNote>}
          <Button type="submit" variant="primary" className="w-full" disabled={pin.length < 4}>Watch live</Button>
        </form>
      </Card>
    </Centered>
  );
}

function LiveAudience({ auctionId, projector, onLost }: { auctionId: string; projector: boolean; onLost: () => void }) {
  const [celebrate, setCelebrate] = useState<string | null>(null);
  const [squads, setSquads] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [soundSkipped, setSoundSkipped] = useState(false);
  const hideTimer = useRef<number | undefined>(undefined);
  const sound = useAudioState();
  const live = useLiveAuction<LiveSnapshot>(auctionId, 'audience', {
    onEffect: (e) => {
      playEffect(e);
      if (e.kind === 'SOLD') setCelebrate(String(e.data.appearanceId));
      if (e.kind === 'REVEAL' && isRevealHighlight(e.data)) setCelebrate(`reveal:${String(e.data.step)}`);
    },
  });
  const s = live.snapshot;
  useAudioSync(s);
  const remaining = useCountdown(s?.lot, live.receivedAt, live.rtt);
  const startCountdown = useStartCountdown(s?.auction.countdownMs, live.receivedAt, live.rtt);
  const rosters = useRosters(auctionId, s?.display.showRosters ? s.rostersVersion : undefined, 'audience');

  useEffect(() => {
    if (live.conn === 'revoked' || (live.conn === 'error' && live.error === 'AUDIENCE_SESSION')) onLost();
  }, [live.conn, live.error, onLost]);

  useEffect(() => {
    const onFs = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Auto-hide controls on the projector after a few seconds without movement.
  useEffect(() => {
    if (!projector) return;
    const show = () => {
      setControlsVisible(true);
      window.clearTimeout(hideTimer.current);
      hideTimer.current = window.setTimeout(() => setControlsVisible(false), 4000);
    };
    show();
    window.addEventListener('mousemove', show);
    window.addEventListener('keydown', show);
    return () => {
      window.removeEventListener('mousemove', show);
      window.removeEventListener('keydown', show);
      window.clearTimeout(hideTimer.current);
    };
  }, [projector]);

  if (!s) return <Centered><LoadingBlock label="Connecting…" /></Centered>;
  const canShowSquads = s.display.showRosters && (s.display.showFinalSquads || s.auction.status !== 'COMPLETED');
  const hideControls = projector && !controlsVisible;
  const controlButtons = (
    <>
      <SoundControls compact />
      {canShowSquads && (
        <Button size="sm" variant={squads ? 'secondary' : 'ghost'} icon={<Users className="size-4" />} aria-pressed={squads} onClick={() => setSquads((v) => !v)}>
          Squads
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        icon={fullscreen ? <Minimize className="size-4" /> : <Maximize className="size-4" />}
        aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
        onClick={() => (document.fullscreenElement ? void document.exitFullscreen() : void document.documentElement.requestFullscreen?.().catch(() => {}))}
      />
    </>
  );

  return (
    <div className={projector && !controlsVisible ? 'cursor-none' : undefined}>
      <ProjectorView
        countdownMs={startCountdown}
        snapshot={s}
        remainingMs={remaining}
        conn={live.conn}
        rosters={rosters}
        celebrate={celebrate}
        showSquads={squads}
        controls={
          <div className={`flex items-center gap-2 transition-opacity ${hideControls ? 'pointer-events-none opacity-0' : 'opacity-100'}`} role="toolbar" aria-label="Display controls">
            {controlButtons}
          </div>
        }
      />
      {/* Enable-sound call to action (each device must unlock audio itself). */}
      {projector && !sound.unlocked && !soundSkipped && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/70 p-4 backdrop-blur-md" role="dialog" aria-modal="true" aria-labelledby="sound-title">
          <div className="glass page-enter w-full max-w-md rounded-3xl p-8 text-center">
            <div className="mx-auto flex size-16 items-center justify-center rounded-2xl bg-gradient-to-br from-gold-300 to-gold-500 text-navy-950 shadow-[0_0_40px_rgb(245_197_66/0.45)]">
              <Volume2 className="size-8" />
            </div>
            <h2 id="sound-title" className="text-gradient mt-5 text-2xl font-extrabold">Projector sound</h2>
            <p className="mt-2 text-sm text-slate-300">Browsers need one click before they can play the bid, SOLD and music sounds on this screen.</p>
            <Button variant="gold" size="xl" onClick={() => void audio.unlock()} clickSound={false} className="mt-6 w-full">
              {sound.blocked ? 'Sound blocked — click to retry' : 'Click to enable sound'}
            </Button>
            <button type="button" onClick={() => setSoundSkipped(true)} className="mt-3 text-sm font-semibold text-slate-400 underline-offset-4 hover:text-white hover:underline">
              Continue without sound
            </button>
          </div>
        </div>
      )}
      {/* Phones and tablets: floating controls. Large screens show them in the projector's bottom bar. */}
      <div className={`glass fixed bottom-14 right-3 z-40 flex flex-wrap items-center gap-2 rounded-2xl p-2 transition-opacity lg:hidden ${hideControls ? 'pointer-events-none opacity-0' : 'opacity-100'}`} role="toolbar" aria-label="Display controls">
        {controlButtons}
      </div>
    </div>
  );
}
