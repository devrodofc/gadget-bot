export const deletionPrefix = 'teams:delete:';

export const deletionMessages = {
  deletion_denied: 'Você não tem autorização para excluir esta equipe.',
  deletion_missing: 'Essa equipe não está disponível para exclusão.',
  deletion_members: 'Só é possível excluir sua equipe quando você é o único integrante.',
  deletion_participation: 'Há uma operação de participação pendente. Resolva-a antes de excluir a equipe.',
  deletion_busy: 'A exclusão já está em andamento. Em caso de interrupção, avise a administração.',
  deletion_review: 'A exclusão ficou pendente de revisão administrativa. Os vínculos permanecem reservados.',
  deletion_resources: 'Os recursos registrados precisam de revisão administrativa antes da exclusão.',
  deletion_permissions: 'O bot não conseguiu confirmar as permissões ou a hierarquia necessárias.',
  deletion_inventory: 'O bot não conseguiu verificar todos os canais da categoria.',
  deletion_stale: 'A confirmação expirou ou ficou desatualizada. Abra uma nova confirmação.',
  deletion_failed: 'Não foi possível concluir a operação de exclusão.',
  invalid_motive: 'Informe um motivo válido para a exclusão administrativa.',
};
