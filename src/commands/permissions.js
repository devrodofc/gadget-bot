export const categories = {
  members: 'Membros',
  leaders: 'Líderes',
  admin: 'Administradores',
};

export function canUseCommand(command, interaction, adminUserIds = [], teamInvites) {
  if (command.category === 'admin' && !adminUserIds.includes(interaction.user?.id)) return false;
  if (command.requiresTeamLeader && !teamInvites?.isLeader(interaction.user?.id)) return false;
  const required = command.requiredPermissions;
  return required === 0n || interaction.memberPermissions?.has(required) === true;
}
