// As mensagens do terminal devem vir do código, sem dados de requisições ou exceções.
export const logger = {
  info: (message) => console.info(`[INFO] ${message}`),
  warn: (message) => console.warn(`[WARN] ${message}`),
  error: (message) => console.error(`[ERROR] ${message}`),
};
