import { ApplicationCommandOptionType } from 'discord.js';

export function commandEntries({ name, description, options }, parent = '') {
  const path = parent ? `${parent} ${name}` : name;
  const children = options?.filter(({ type }) =>
    type === ApplicationCommandOptionType.Subcommand || type === ApplicationCommandOptionType.SubcommandGroup,
  );

  return children?.length ? children.flatMap((child) => commandEntries(child, path)) : [{ path, description }];
}
