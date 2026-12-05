export const categories = {
  members: 'Membros',
  leaders: 'Líderes',
  admin: 'Administradores',
};

export function canUseCommand(command, interaction, adminUserIds = []) {
  if (command.category === 'admin' && !adminUserIds.includes(interaction.user?.id)) return false;
  const required = command.requiredPermissions;
  return required === 0n || interaction.memberPermissions?.has(required) === true;
}
