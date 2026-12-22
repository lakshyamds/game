import { RotateCcw, ArrowLeft } from 'lucide-react';
import type { RoomDoc, RoomPlayer, TeamId } from '../types/game';

interface ResultsScreenProps {
  room: RoomDoc;
  players: RoomPlayer[];
  myUid: string | null;
  onBackToLobby: () => void;
  onLeave: () => void;
}

export function ResultsScreen({ room, players, myUid, onBackToLobby, onLeave }: ResultsScreenProps) {
  const isHost = myUid === room.hostUid;
  const winnerLabel =
    room.winner === 'red'
      ? 'Red Team (Solar) Wins'
      : room.winner === 'blue'
        ? 'Blue Team (Nova) Wins'
        : 'Match Drawn';

  const sortTeam = (team: TeamId): RoomPlayer[] =>
    players
      .filter((p) => p.team === team)
      .sort((a, b) => b.kills - a.kills || b.damageDealt - a.damageDealt);

  const renderBoard = (team: TeamId) => {
    const teamPlayers = sortTeam(team);
    const isRed = team === 'red';
    return (
      <section className="rounded-2xl bg-[#0d111d]/90 border border-white/[0.1] backdrop-blur-sm overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.08]">
          <h2 className={`font-display text-2xl font-bold ${isRed ? 'text-red-400' : 'text-sky-400'}`}>
            {isRed ? 'Red Team (Solar)' : 'Blue Team (Nova)'}
          </h2>
          <span className="font-display text-3xl font-bold font-mono-tabular text-white">
            {isRed ? room.redScore : room.blueScore}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead>
              <tr className="text-xs text-slate-400 border-b border-white/[0.06]">
                <th className="py-2.5 px-5 font-medium">Player</th>
                <th className="py-2.5 px-3 font-medium text-right">Kills</th>
                <th className="py-2.5 px-3 font-medium text-right">Deaths</th>
                <th className="py-2.5 px-3 font-medium text-right">Damage</th>
                <th className="py-2.5 px-5 font-medium text-right">Acc</th>
              </tr>
            </thead>
            <tbody>
              {teamPlayers.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 px-5 text-center text-slate-500">
                    No players on this team
                  </td>
                </tr>
              ) : (
                teamPlayers.map((p) => {
                  const acc = p.shotsFired > 0 ? Math.round((p.shotsHit / p.shotsFired) * 100) : 0;
                  return (
                    <tr
                      key={p.uid}
                      className={`border-b border-white/[0.04] last:border-b-0 ${
                        p.uid === myUid ? 'bg-white/[0.06]' : ''
                      }`}
                    >
                      <td className="py-3 px-5 font-medium text-white truncate max-w-[160px]">
                        <span className="font-mono-tabular text-xs text-slate-400 mr-2">
                          P{p.playerNumber}
                        </span>
                        {p.name}
                        {p.uid === myUid ? ' (You)' : ''}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-tabular text-white font-semibold">
                        {p.kills}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-tabular text-slate-300">
                        {p.deaths}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-tabular text-slate-300">
                        {p.damageDealt}
                      </td>
                      <td className="py-3 px-5 text-right font-mono-tabular text-slate-300">
                        {acc}%
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    );
  };

  return (
    <div className="h-[100dvh] lg:h-auto lg:min-h-[100dvh] starfield-bg text-[#eef2f7] px-4 sm:px-8 py-4 sm:py-8 pl-safe pr-safe flex flex-col justify-center overflow-y-auto">
      <div className="max-w-5xl w-full mx-auto space-y-4 sm:space-y-8">
        <div className="text-center space-y-1 sm:space-y-2">
          <p className="text-xs text-slate-400 font-mono-tabular">
            Room {room.roomCode} · Final Score {room.redScore} – {room.blueScore}
          </p>
          <h1
            className={`font-display text-3xl sm:text-6xl font-bold tracking-wide ${
              room.winner === 'red'
                ? 'text-red-400'
                : room.winner === 'blue'
                  ? 'text-sky-400'
                  : 'text-white'
            }`}
          >
            {winnerLabel}
          </h1>
        </div>

        <div className="grid grid-cols-1 landscape:grid-cols-2 lg:grid-cols-2 gap-3 sm:gap-6">
          {renderBoard('red')}
          {renderBoard('blue')}
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
          {isHost ? (
            <button
              type="button"
              onClick={onBackToLobby}
              className="w-full sm:w-auto min-h-[48px] px-7 rounded-xl bg-red-600 hover:bg-red-500 text-sm font-semibold text-white flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Return to Lobby for Next Match</span>
            </button>
          ) : (
            <p className="text-sm text-slate-400">Waiting for host to reset the lobby.</p>
          )}
          <button
            type="button"
            onClick={onLeave}
            className="w-full sm:w-auto min-h-[48px] px-6 rounded-xl border border-white/[0.14] hover:bg-white/[0.06] text-sm font-medium text-slate-200 flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Leave Room</span>
          </button>
        </div>
      </div>
    </div>
  );
}
