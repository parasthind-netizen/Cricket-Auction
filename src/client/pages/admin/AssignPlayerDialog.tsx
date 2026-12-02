/**
 * Assign a leftover player (unsold, or never put up) straight to a team at a
 * price, without bidding. The server applies the usual squad and budget checks
 * and records it as a sale, so reports and budgets include it.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { commandToast, sendAdminCommand } from '../../lib/admin-hooks';
import { Button, Field, Input, Modal, Select } from '../../components/ui';

interface TeamOption {
  id: string;
  name: string;
  remaining: number;
  maxBid: number;
}

export function AssignPlayerDialog({
  open,
  onOpenChange,
  auctionId,
  enrollmentId,
  playerName,
  basePrice,
  onDone,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  auctionId: string;
  enrollmentId: string;
  playerName: string;
  basePrice: number;
  onDone?: () => void;
}) {
  const qc = useQueryClient();
  const teams = useQuery({ queryKey: ['assign-teams', auctionId], enabled: open, queryFn: () => api.get<TeamOption[]>(`/api/admin/auctions/${auctionId}/teams`) });
  const [teamId, setTeamId] = useState('');
  const [price, setPrice] = useState(String(basePrice));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setTeamId('');
      setPrice(String(basePrice));
    }
  }, [open, basePrice]);
  const amount = Number(price);
  const team = teams.data?.find((t) => t.id === teamId);
  const problem = !team ? null : !Number.isInteger(amount) || amount < 1 ? 'Enter a whole number of points' : amount > team.maxBid ? `${team.name} can pay at most ${team.maxBid} pts` : null;
  const confirm = async () => {
    setBusy(true);
    const r = await sendAdminCommand(auctionId, { type: 'PLAYER_ASSIGN', enrollmentId, teamId, amount });
    setBusy(false);
    if (commandToast(r, `${playerName} assigned to ${team?.name ?? 'the team'}`)) {
      onOpenChange(false);
      void qc.invalidateQueries({ queryKey: ['assign-teams', auctionId] });
      onDone?.();
    }
  };
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={`Assign ${playerName}`}
      description="Puts the player straight into a team at this price, without bidding. The team's purse is charged and squad limits apply; the audit log records it."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!team || !!problem} onClick={confirm}>
            Assign
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-[3fr_2fr]">
        <Field label="Team" htmlFor="assign-team">
          <Select id="assign-team" value={teamId} onChange={(e) => setTeamId(e.target.value)}>
            <option value="">Choose a team</option>
            {(teams.data ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.remaining} pts left)
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Price (points)" htmlFor="assign-price" hint="Starts at the player's base price.">
          <Input id="assign-price" type="number" min={1} value={price} onChange={(e) => setPrice(e.target.value)} />
        </Field>
      </div>
      {problem && <p className="mt-3 text-sm text-amber-200">{problem}</p>}
    </Modal>
  );
}
