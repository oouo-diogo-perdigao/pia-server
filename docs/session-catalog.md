# Catálogo de sessões

Em [Gravações](https://pia.travelrpg.com/#recordings), use a busca por título, data ISO ou código e os filtros por campanha e situação. Cada página lista vinte registros. A tabela começa pela data, seguida da sessão no formato S01E02 - Título. Sem número conhecido, aparece só o título. O filtro por temporada continua disponível. Selecione YouTube no filtro de material para ver as sessões com vídeo. Selecione a campanha para acessar o RSS e as transcrições gerais acima da tabela. Em Todas esses links ficam agrupados por campanha. Arquivos inclui as gravações do servidor e seus ZIPs. Não processadas e em andamento inclui gravações sem publicação vinculada, mesmo que enviadas ao Drive anteriormente. Isso não insere os ZIPs antigos na fila. Use os filtros de temporada, material e situação em conjunto com a busca. O botão Atualizar catálogo consulta o PostgreSQL. A tela consulta a API a cada 15 segundos enquanto a aba está visível. Registros em andamento aparecem primeiro. A data de gravação vem da fila ou do nome do arquivo e pode estar ausente.

## Capas e campanhas finalizadas

Selecione uma capa para consultar a campanha. O nome continua disponível na busca, ao passar o mouse e para leitores de tela. Na falta de imagem, aparecem as iniciais. A sincronização procura cover.jpg, cover.png, cover.webp, cover.jpeg ou Folder.jpg no diretório da campanha. O navegador carrega as capas do domínio rpgsv2.travelrpg.com.

A opção Mostrar campanhas finalizadas começa desativada. Ela inclui somente campanhas da raiz campaigns marcadas com closed em pia_server.campaigns, associadas pelo caminho rss_key. A listagem do R2 e a consulta no PostgreSQL ignoram Jogos Arquivados inclusive com a opção ativada. Registros históricos dessa pasta ficam preservados fora da consulta. Sem informação de encerramento, a campanha permanece visível. A opção afeta a tabela, as abas, os filtros e os links compartilhados, sem remover registros, excluir ZIPs ou modificar o processamento.

## Metadados dos feeds

A referência do servidor é pia_server.campaigns, por conta e caminho RSS. A primeira leitura de um feed usa campaign_details do documento Apps/podcast_automation/campaigns no perfil criptografado em pia_server.profiles, com os demais campos recuperados do canal RSS. A importação não sobrescreve edições. O perfil local do desktop permanece separado. A identificação automática do servidor usa campanhas abertas com narrador. O caminho do RSS permanece estável mesmo quando o nome muda. O publicador não consulta o antigo details.json remoto. A descrição da campanha alimenta itunes:summary do canal. O itunes:summary de cada episódio é montado separadamente pelo gerador de RSS com o link da campanha e os dados disponíveis do arquivo .resumo.json. O catálogo mantém os vínculos pelo caminho original. Alterações feitas em Gerenciar campanhas atualizam os metadados públicos do canal no RSS quando necessário. Os campos narrador, jogadores, nome interno e encerramento são administrativos.

## Gestão e movimentação

Em Gravações, Gerenciar campanhas lista todas as campanhas, inclusive finalizadas. O editor distingue nome interno e título público. Informe pares de jogador e personagem e o narrador de cada campanha ativa. Um narrador pode ter mais de uma campanha ativa. A edição exige a revisão corrente.

Anterior e Próximo preservam a posição da página e voltam ao início da área interna da tabela. Na coluna Ações à direita, Editar episódio permite corrigir o título, a temporada e o número no catálogo e no RSS, preservando GUID e links.

Processar no servidor envia a gravação pendente à fila pelo POST /api/sessions/start autenticado. A PIA verifica a conta, o acesso ao ZIP e o estado da gravação. O processamento pode consumir créditos do Gemini e gerar publicações e notificações conforme a configuração. Uma sessão em andamento não pode ser iniciada novamente nem excluída.

Excluir sessão abre uma prévia autenticada pelo POST /api/sessions/remove. Digite exatamente o nome exibido e confirme em até cinco minutos. O servidor confere novamente os vínculos e o conteúdo. A operação envia os originais associados no Drive à lixeira, limpa as cópias de trabalho, retira o episódio do RSS e da transcrição compartilhada, remove os arquivos identificados no R2 e retira a sessão do catálogo. Vídeos externos no YouTube permanecem no canal. Em caso de falha parcial, confira uma nova prévia antes de repetir. Os serviços não compartilham uma transação.

Em uma linha publicada com MP3 e campanha reconhecida, use Mover episódio. Escolha outra campanha, confira os números sugeridos e confirme a alteração dos dois feeds. Se o número estiver ocupado, o formulário propõe o próximo livre na temporada. O servidor valida novamente no catálogo e no RSS. A alteração afeta o catálogo e a distribuição RSS, preservando arquivos originais, GUID, URL do áudio e vídeo. Não move arquivos no bucket nem reescreve o índice HTML de transcrições, o YouTube ou anúncios antigos. ZIPs sem publicação não têm item RSS para mover.

O POST /api/campaigns usa a sessão e a origem do painel. A tabela pia_server.episode_moves mantém a atribuição e uma cópia XML do item para recuperação. Os feeds são atualizados fora da requisição, com escrita condicional pelo ETag. O destino é gravado antes da remoção da origem. Em falha parcial pode haver duplicação temporária. Confira rss_pending e rss_failed em session_sources. A reconciliação tenta novamente a cada minuto e revisa correções a cada 15 minutos após regenerações pelo publicador. Conflitos de numeração após mudanças externas exigem revisão do RSS antes de continuar. Não apague a tabela de movimentações.

## Narrador com mais de uma mesa

Quando o narrador identificado na gravação tem mais de uma campanha ativa, o worker devolve needs_campaign antes de juntar o áudio. O painel do Discord mostra um botão por mesa e a gravação fica com a situação Escolher mesa. A primeira escolha válida é gravada em recording.json como campaignKey e a fila retoma a preparação. As sugestões de nome do episódio aparecem depois, já com a campanha e os personagens da mesa escolhida. Narradores com uma campanha ativa não recebem a pergunta. Com a mesa escolhida, a troca de temporada considera só as gravações dela no canal.

Publique primeiro o worker do pia-podcast com esse suporte e depois a PIA. O worker anterior usaria sempre a primeira mesa.

A versão catalog-aa48287-v16 e as anteriores recriam o índice único campaign_narrator ao iniciar. Antes de voltar para elas, deixe no máximo uma campanha ativa por narrador, ou a PIA não inicia.

Em Gerenciar campanhas, a opção + Nova campanha cria o cadastro. A pasta no armazenamento usa o nome inicial e não muda depois. A criação gera um RSS sem episódios e a página de transcrições, em segundo plano. A capa é cortada em quadrado no navegador e enviada como cover.jpg por POST /api/campaigns/cover. A imagem anterior fica em cover-anterior.jpg. Aplicativos de podcast podem demorar a mostrar a troca, porque o endereço da imagem é o mesmo.

## Jogadores e nicks

Em Gravações, Jogadores e nicks liga o nome real aos usuários do Discord e ao ID usado nas menções. O nome precisa ser igual ao da campanha. GET e POST /api/podcast/people usam pia_server.podcast_people, com controle de revisão. Enquanto a conta não salvar pela web, valem nomes_reais e discord_users do perfil enviado pelo desktop. Depois do primeiro salvamento, a tabela substitui os dois campos e edições feitas no desktop deixam de valer no servidor. Inclua a tabela no backup do esquema.

Em Gravações, Configurações reúne formatos publicados, duração mínima, dados do feed, tratamento de áudio, armazenamento e canais da Tav.gg. GET e POST /api/podcast/settings usam pia_server.podcast_settings, com a mesma regra: o perfil do desktop vale até o primeiro salvamento pela web. Com pessoas e configurações salvas, a conta processa sem perfil do desktop. O e-mail do dono no RSS é sempre o da conta (accounts.email). A coluna campaigns.owner_email guarda o que já foi gravado, e a sincronização corrige os feeds diferentes, inclusive os de campanhas finalizadas. A troca de armazenamento é recusada quando o destino difere da origem cadastrada em session_sources. Inclua a tabela no backup do esquema.

Reconstruir feeds (POST /api/podcast/feeds) executa src/feed_rebuild.py com o código de RSS de vendor/pia-podcast, uma campanha ativa por vez e com session_sources bloqueada. Em seguida, reaplica edições e episódios movidos. A operação é recusada durante uma publicação e repete a campanha se um arquivo mudar no meio. O andamento fica em memória e se perde em um reinício, sem deixar feed pela metade. A página de transcrições segue episode_moves: o episódio movido entra no destino, sai da origem e usa o código e o título atuais. A coluna campaigns.page guarda o ETag da página gerada. NULL com rss_pending em session_sources pede uma página nova. Se o publicador substituir a página de uma campanha com episódio movido, a revisão de 15 minutos a refaz. Ao atualizar o worker, confira se rssTranscriptionUpdate.py continua igual ao de vendor.

Depois da publicação, o servidor anuncia no canal da gravação no Discord e nos canais escolhidos da Tav.gg, sem as menções do Discord. A pendência guarda o que falta por canal. Retomar o anúncio não repete o que já foi confirmado.

## Fontes e limites

- A inicialização cria as tabelas pia_server.session_catalog e pia_server.session_sources no PostgreSQL existente. Inclua também pia_server.campaigns e pia_server.episode_moves no backup do esquema. A remoção da conta exclui seus registros em cascata.
- A cada dez segundos o servidor reconcilia os metadados locais da fila por conta e ID. Guarda a etapa e o percentual quando informados, o ZIP no Drive e os links devolvidos pelo publicador. O catálogo não executa jobs.
- A origem histórica é cadastrada por conta em session_sources com account_id, endpoint, bucket e public_url, conferidos com o conector de armazenamento escolhido no perfil. A origem de produção é rpgsv2. Os segredos são lidos pelo conector durante a sincronização. Para cadastrar outra origem, confirme a titularidade e o uso exclusivo do bucket pela conta antes de inserir esses quatro campos. Uma alteração no conector interrompe a leitura até a revisão do cadastro.
- O inventário usa ListObjectsV2 paginado no R2 a cada 15 minutos, com verificação a cada minuto. Para solicitar nova leitura, defina synced_at como NULL apenas na linha da conta. Em falha, o último inventário segue visível. Não são baixadas gravações. O histórico é mantido quando um objeto some ou muda de nome, então links antigos podem deixar de abrir.
- O padrão é pasta/campanha/arquivo, nas raízes campaigns e Ainda sem feed. Materiais com mesmo nome-base são associados entre si. Quando o título difere, a associação exige campanha, data e código de episódio idênticos e um único áudio candidato. Materiais ambíguos ficam separados. Músicas ficam fora. A presença de RSS indica um feed da campanha, sem garantir que o áudio esteja publicado nele.
- GET /api/sessions exige sessão web, usa somente o ID autenticado e suporta ETag. A resposta contém sessions e, quando cadastrado, source com a última atualização e o indicador de falha. A união entre publicação e acervo usa a URL do MP3. Um ZIP antigo sem URL de publicação permanece independente. O total de registros pode superar o número de sessões únicas. Permissões de arquivos no Drive permanecem inalteradas.

## Vídeos do YouTube

A origem rpgsv2 usa o canal [Nossa Mesa Nossas Lendas](https://www.youtube.com/@nossamesanossalendas), identificado por UC4VNp9FoAldXidF1YRE1Qkw. O histórico foi carregado a partir da playlist pública de envios UU4VNp9FoAldXidF1YRE1Qkw. Dos 187 vídeos, 153 tinham código de episódio e correspondência única.

A tabela session_sources mantém channel_id, youtube (mapa de IDs públicos para títulos), youtube_checked e youtube_failed por conta. O servidor consulta o feed Atom a cada 15 minutos sem credenciais. A consulta do catálogo cruza os títulos com as sessões que possuem MP3, exigindo temporada, episódio e título únicos nos dois lados após normalização de acentos, pontuação e caixa. Tanto o vídeo quanto o áudio podem chegar primeiro. Ambiguidades ficam sem link. Os dados do canal não são expostos em bloco ao cliente.

O feed traz apenas os últimos 15 vídeos. O histórico persiste se a consulta falhar. Alterações antigas, remoções ou envios que saírem da janela antes da leitura exigem reconciliação com a playlist completa. Ao trocar de canal, limpe o mapa e a data de consulta na mesma transação.

## ZIPs no Drive

Na coluna Ações use Gerenciar ZIP. Para enviar à lixeira ou excluir definitivamente, digite o nome exato da sessão exibido na confirmação. A PIA lê o arquivo na conta vinculada à gravação e confere o ID, tipo, pasta, tamanho, nome atual e permissões. O servidor recusa sessões em curso ou que ainda dependem do arquivo. O POST /api/sessions/zip exige login e mesma origem. A ação inspect só consulta. A ação trash move um único ZIP à lixeira. Para liberar espaço, reabra Gerenciar ZIP e digite novamente o nome da sessão antes de confirmar delete. A exclusão definitiva exige que a PIA tenha enviado aquele ZIP à lixeira e que o Drive confirme que ele continua lá. Não esvazia a lixeira inteira. Os registros históricos e materiais publicados são preservados. A remoção das faixas originais pode impedir reprocessamento. Se alguém restaurar um arquivo pelo Drive, Gerenciar consulta novamente o estado antes de agir.

## Implantação

### Histórico de falhas

Em Gravações, use Ver falhas na coluna de status. As últimas dez falhas registradas por sessão ficam em recording.json e no catálogo da conta, inclusive após outra tentativa. A mais recente aparece primeiro, com horário de Brasília, etapa, orientação e referência. Mensagens brutas, argumentos, caminhos completos e respostas de provedores não devem ser exibidos.

Em produção o ConfigMap worker-code executa diagnostic_runner.py e envia um evento error com diagnostic. O cliente montado em /run/podcast-client/client.py precisa repassar esse evento. Preserve ambos ao reprovisionar. Para FFmpeg 5.1.9, o adaptador usa -filter_complex_script em vez da sintaxe -/filter_complex. Confira a compatibilidade com áudio sintético ao trocar a imagem. Logs detalhados ficam em /data/jobs/<hash>/diagnostics.jsonl no pod.

Na Oracle, a imagem local pia-server:catalog-aa48287-v8 foi montada sobre a revisão aa48287. A configuração PIA_IMAGE no Compose seleciona essa imagem até a integração na imagem oficial. Ao publicar a versão oficial com estes arquivos, voltar para ghcr.io/oouo-diogo-perdigao/pia-server:main, baixar a imagem, conferir a fila vazia e recriar apenas pia-server. Verificar /health, /catalog.js, a resposta 401 em /api/sessions sem login e a tela com login. A reversão para a versão anterior preserva as tabelas, mas interrompe a indexação.

Execute node --test e python3 -m unittest discover -s test -p 'test_session*.py'. Os testes de inventário usam nomes fictícios sem acesso ao armazenamento.

## Etapas e retomada

Em Gravações, abra Ver etapas na linha vinculada à gravação. A janela consulta
GET /api/sessions/steps?id=... a cada dois segundos com a sessão web da conta.
Percentuais e participantes dependem dos eventos do worker. Ver falhas guarda
até dez ocorrências com horário, etapa, causa e referências técnicas filtradas.

Retomar usa POST /api/sessions/start com id, resume e at da falha. O servidor
confere a conta, a etapa e a tentativa antes de enfileirar. A preparação valida
o ZIP e reutiliza os arquivos salvos. Publicação reutiliza a votação e o estado
do pod, inclusive uploaded e feed_updated. RSS e transcrições são uma etapa
conjunta. Em falha de anúncio confira o Discord antes de confirmar o reenvio.

O worker de produção usa o ConfigMap worker-code. Mantenha resumable.py
sincronizado com server_worker.py do pacote vendorizado. O diretório do runner
deve conter report.py, reader.css e reader.js. Execute check_resume.py nesse
diretório para simular falhas de resumo e RSS sem enviar arquivos.

## Arquivos do Craig e junção

Use Buscar ZIPs do Craig na página Gravações. A PIA procura arquivos .aup.zip
ou craig*.zip diretamente nas pastas do Drive dos bots vinculados. O projeto
deve incluir info.txt, um AUP e FLACs de 48 kHz. O servidor usa os horários
e IDs do Discord do info.txt e exige uma regra para o canal. O ID do arquivo
no Drive evita duplicatas. Alterar o nome no Drive e repetir a busca atualiza
a referência. O lápis na tabela altera o título da sessão. Uma substituição do
conteúdo deve ser importada com outro ID.

Enviar ZIP do Craig importa um arquivo que está no computador. O navegador manda
partes de 4 MiB por POST /api/sessions/upload e repete a parte se a conexão cair.
O servidor confere o projeto, o canal e se a gravação já existe, salva o ZIP na
pasta do Drive do bot e cria a sessão sem iniciar o processamento. O limite é de
8 GiB, com um envio por conta. Envios parados por uma hora são descartados.

Selecione de 2 a 12 gravações ainda não processadas no mesmo canal, bot e pasta.
Unir gravações cria outro ZIP no Drive com um ID próprio. Ordene as partes
antes de confirmar. O modo com horários mantém os intervalos reais e bloqueia
sobreposições acima de um segundo. A emenda consecutiva mantém toda a fala
das partes na ordem escolhida, inclusive trechos duplicados. Não combine uma
gravação de segurança completa com os trechos que ela já cobre.

Os IDs dos participantes definem as faixas. Cada parte dura até o fim da sua
última faixa, incluindo os deslocamentos declarados no projeto. O servidor
completa ausências e caudas com silêncio. A junção é limitada a 24 horas,
40 participantes e ZIP final de 8 GiB. A preparação usa FFmpeg em CPU. Em
Processar no servidor o bot cria um novo painel no Discord, e o worker segue
o fluxo de votação e publicação. A importação ou a junção isolada não publica.

Teste local de temporização com Python 3.11+ e FFmpeg no PATH
`python test/test_audio_parts.py`. Os testes comparam os valores decodificados
amostra por amostra nos dois modos.
