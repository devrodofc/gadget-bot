const dateTime = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function formatTimestamp(occurredAt) {
  const { day, month, year, hour, minute, second } = Object.fromEntries(
    dateTime.formatToParts(new Date(occurredAt)).map(({ type, value }) => [type, value]),
  );
  return `${day}/${month}/${year} às ${hour}:${minute}:${second} (BRT)`;
}
