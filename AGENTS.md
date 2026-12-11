# Instruções para desenvolver o pia-server

## Gitflow

- Use `develop` como base de branches de trabalho e destino das PRs de implementação.
- Promova mudanças validadas por uma PR de `develop` para `main` no mesmo repositório. `main` é a branch padrão e de produção.
- Respeite as proteções de `develop` e `main`: passe pelos checks obrigatórios e mantenha o histórico, sem force-push.
- Use merge que preserve a ancestralidade na promoção. Se não houver trabalho pendente em `develop`, compare as duas pontas após a promoção. Quando precisarem ficar idênticas, avance `develop` em fast-forward até o commit de `main`, pelo procedimento autorizado para branches protegidas. Nunca descarte commits para igualá-las.
- Quando a entrega for solicitada apenas em `develop`, encerre após integrar a PR nessa branch e mantenha a promoção para uma solicitação posterior.

## Quando rodar CI

- Rode a CI de integração em pushes para `develop` e `main` e em PRs destinadas a essas branches.
- Rode a validação completa em PRs para `main` e em pushes para `main`.
- Em `develop`, dispense testes e builds quando só a documentação mudar. Se não for possível identificar os arquivos com segurança, rode a validação completa.
