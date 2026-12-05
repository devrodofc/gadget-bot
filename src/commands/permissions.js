import { PermissionFlagsBits } from 'discord.js';

export const categories = {
  members: 'Membros',
  leaders: 'Líderes',
  admin: 'Administradores',
};

export function requiredPermissionsFor(command) {
  const permissions = command.requiredPermissions;
  return command.category === 'admin' ? permissions | PermissionFlagsBits.Administrator : permissions;
}

export function canUseCommand(command, memberPermissions) {
  const required = requiredPermissionsFor(command);
  return required === 0n || memberPermissions?.has(required) === true;
}
