// Trechos que dependem do parecer do Advogado (plano técnico, seção 3.3).
// Cada chave vira um token {{CHAVE}} nos fragmentos de src/legal/conteudo/*.html.
//
// Formato de cada trecho:
//   texto:     TEXTO PURO, sem HTML (é escapado; tags aparecem literais). E-mails e URLs não viram
//              link: o <a href="mailto:..."> fica no fragmento HTML, fora do trecho. Pode usar
//              tokens de dados, como {{CONTATO_EMAIL}}.
//   revisado:  false até o parecer favorável. Com false, a página mostra o selo
//              "[EM REVISÃO JURÍDICA: <pendencia> <assunto>]" e entra em modo rascunho.
//              Na v1.0 (publicada em 2026-11-17) o helper trecho() fixa revisado:true; um conjunto novo
//              (ex.: '1.1') precisa de um helper próprio com revisado:false até o parecer dele.
//   pendencia: identificador da pendência nos requisitos (P04, P05, P10, P11, T04).
//   assunto:   descrição curta usada no selo e em pendencias().
//
// Os trechos são versionados: JURIDICO['1.0'] é o conjunto usado pelas versões do manifesto
// (src/legal/versoes.js) que apontam juridico: '1.0'. Depois que uma versão é publicada (vigencia
// preenchida), o conjunto dela fica congelado: texto jurídico novo = conjunto novo (ex.: '1.1') e
// versão nova do documento. O teste de hash (test/legal.test.js) falha se uma versão publicada mudar.
// Antes da publicação, o parecer só altera este arquivo (texto e revisado:true); nenhuma rota muda.
// Redação da v1.0: parecer jurídico sobre f1338f7 (seção 4, Caminho A), copiada literalmente; DIREITOS_MUSICAS_GERADAS
// foi aprovado sem ajuste (4.12). Release legal v1.0 (2026-11-17): parecer final do Advogado favorável sobre 59a1a82,
// com as correções obrigatórias F.4 aplicadas literalmente (3f1cccf); os 16 trechos estão revisado:true e o conjunto
// '1.0' está congelado (sha256 em versoes.js).
// A v1.0 não cita a feature 0001: os trechos dela estão em docs/legal-v1.1-rascunho.md (fora do código).
//
// v1.1 (feature 0004): parecer do Advogado sobre 3862937 (favorável com ressalvas), textos literais. DADOS_CONTA_SUNO,
// AUDIO_SUNO e SALVAGUARDAS_TRANSFERENCIA aprovados sem ajuste; HISTORICO_GERACOES (R2), DESCONEXAO_SUNO (R4) e
// DIREITOS_MUSICAS_GERADAS (R6) com o texto literal do parecer, todos com trecho() (revisado:true). JURIDICO['1.1'] parte do conjunto '1.0' final. Os trechos que não mudam são os mesmos
// objetos aprovados no release v1.0 (revisado:true). Release legal v1.1 (2026-11-18): os trechos novos ou alterados
// estão revisado:true e o conjunto '1.1' está congelado (sha256 em versoes.js). Conferência de cada afirmação nova
// contra o código: docs/legal-v1.1-conferencia.md.

const trecho = (pendencia, assunto, texto) => Object.freeze({ texto, revisado: true, pendencia, assunto });

const V1_0 = Object.freeze({
  BASE_LEGAL_TREINAMENTO: trecho('P10', 'base legal do treinamento',
    "para treinar modelos de IA e melhorar o serviço com conversas, prompts e outros conteúdos de texto que você envia à PIA: legítimo interesse do controlador (inciso IX e art. 10), limitado aos dados necessários, com transparência e com o direito de pedir a qualquer momento que seus dados deixem de ser usados (seção Direitos do titular). Dados pessoais sensíveis, como dados de saúde, biométricos ou de crianças e adolescentes, não são usados em treinamento com base no legítimo interesse e, quando identificados, são retirados dos conjuntos de treinamento. Gravações de voz só poderão ser usadas em treinamento com o consentimento específico e destacado de cada pessoa gravada (art. 11, inciso I), pedido à parte, fora destes documentos;"),
  CONSENTIMENTO_TERCEIROS_DISCORD: trecho('P11', 'terceiros gravados no Discord',
    "Enquanto a gravação está ativa, o bot avisa no canal que ela está acontecendo. Quem configura a gravação deve avisar os participantes antes de começar e respeitar quem não quiser ser gravado. As gravações de voz de todos os participantes, inclusive de pessoas que não usam a PIA (terceiros), servem apenas para entregar a gravação a quem a configurou, na pasta da PIA no Google Drive dessa pessoa. Nenhuma gravação de voz é usada para treinar modelos de IA. Pessoas gravadas podem pedir informações, acesso ou exclusão pelo e-mail {{CONTATO_EMAIL}}, informando o servidor, o canal, a data aproximada e o seu nome de usuário no Discord."),
  LIMITACAO_CDC: trecho('P10', 'limitação de responsabilidade frente ao CDC',
    "Nada nestes Termos afasta ou limita direitos que a lei não permite renunciar, inclusive os previstos no Código de Defesa do Consumidor e na LGPD. As limitações acima não se aplicam a danos causados por dolo ou culpa grave, nem à responsabilidade por tratamento de dados pessoais em desacordo com a LGPD. Se a relação com você for de consumo, valem integralmente as regras do Código de Defesa do Consumidor, inclusive o direito de propor ação no seu domicílio."),
  OPT_OUT_TREINAMENTO: trecho('P10', 'opt-out de treinamento',
    "Você pode pedir, a qualquer momento e sem custo, que seus dados deixem de ser usados para treinar modelos. Basta enviar um e-mail para {{CONTATO_EMAIL}} com o assunto 'Opt-out de treinamento', a partir do e-mail da sua conta. Confirmamos o pedido em até 15 dias, e ele vale para todos os treinamentos feitos depois da confirmação. Treinamentos feitos antes do pedido continuam válidos, e dados já incorporados a modelos treinados podem não ser removíveis desses modelos. Se você quiser também que suas cópias guardadas para treinamento sejam apagadas, peça a eliminação no mesmo e-mail. Pessoas que não usam a PIA, mas foram gravadas em canais do Discord, podem pedir informações, acesso ou eliminação da gravação pelo mesmo e-mail, informando o servidor, o canal, a data aproximada da gravação e o seu nome de usuário no Discord, para que possamos localizá-la."),
  REMOCAO_DADOS_TREINADOS: trecho('P10', 'remoção de dados já treinados',
    "Se você pedir a eliminação dos seus dados, eles também são retirados das cópias guardadas para treinamento e deixam de ser usados em novos treinamentos. Modelos que já foram treinados antes do pedido podem não permitir a remoção individual desses dados, no limite técnico do que é possível hoje (art. 16 da LGPD). Nesse caso, não usamos esses modelos para identificar você."),
  PRAZO_RESPOSTA_TITULAR: trecho('P10', 'prazo de resposta ao titular',
    "Se você pedir confirmação de que tratamos seus dados ou acesso a eles, enviamos uma resposta simplificada imediatamente, assim que confirmarmos que o pedido veio do e-mail da sua conta, ou, se preferir, uma declaração clara e completa, com a origem dos dados, os critérios usados e a finalidade, em até 15 dias contados do pedido. Os demais pedidos são respondidos em até 15 dias contados do recebimento. Se não for possível atender de imediato, informamos os motivos nesse prazo. O atendimento é gratuito."),
  TREINAMENTO_MICROSOFT: trecho('P11', 'dados da Microsoft no treinamento',
    "A PIA não usa dados obtidos da sua conta Microsoft (e-mails, agenda e arquivos, via Microsoft Graph) para treinar modelos. Conversas e prompts que você envia à PIA podem ser usados para treinamento, exceto trechos de e-mails, eventos, arquivos ou outros conteúdos obtidos do Google ou da Microsoft que apareçam nessas conversas, que são excluídos antes de qualquer treinamento."),
  // T04 resolvida pela v3.1 dos requisitos (0.0, item 1): a PIA guarda IP no access log do Traefik e no CrowdSec. Redação do Adendo 2 do parecer, frase neutra sem prazo. Prazo e rotação pendentes (P14).
  LOGS_ACESSO: trecho('T04', 'logs de acesso',
    "A PIA guarda registros de acesso com o seu endereço IP. A cada acesso, o servidor registra o endereço IP e a porta de origem, a data e a hora, o método, o endereço da página acessada, o domínio, o código de resposta e dados técnicos da conexão segura (TLS). Uma ferramenta automática de segurança (CrowdSec) analisa esses registros para detectar e bloquear tentativas de abuso e guarda os endereços IP bloqueados. Usamos esses dados apenas para segurança, prevenção de abuso e diagnóstico de falhas, com base no legítimo interesse do controlador (art. 7º, inciso IX, da LGPD) e, quando necessário, para o exercício regular de direitos em processo judicial, administrativo ou arbitral (art. 7º, inciso VI), inclusive para atender ordem judicial ou pedido de autoridade competente. Esses registros são mantidos pelo tempo necessário para segurança e prevenção de abuso e não são usados para treinar modelos. O provedor de hospedagem e os serviços de terceiros que você usa com a PIA, como Google e Discord, também podem registrar o seu endereço IP, conforme as políticas de cada um."),
  // Parecer jurídico (f1338f7), 4.4, Caminho A: hoje voz e MP3 não entram no treinamento (sem cópia própria;
  // ler o Drive viola a Limited Use). Mudar isso exige versão nova (Caminho B, 4.15), decisão do Diogo.
  TREINAMENTO_MP3_GERADOS: trecho('P11', 'voz e MP3 fora do treinamento',
    "Hoje a PIA não guarda cópia das músicas geradas (MP3/WAV) nem das gravações de voz e, por isso, não as usa para treinar modelos. Se isso mudar, publicaremos uma nova versão destes documentos antes, com aviso prévio."),
  // F2-10 (RF10, CA26): aviso no embed "🔴 Gravação em andamento" do bot (src/recording_panel.js, trainingNotice()).
  // Redação do parecer jurídico, 4.14. Não é usado nas páginas.
  AVISO_GRAVACAO_DISCORD: trecho('P11', 'aviso de gravação no Discord',
    "Este canal está sendo gravado pela PIA. O áudio de cada participante vai para o Google Drive de quem configurou a gravação. As vozes gravadas não são usadas para treinar modelos. Se não quiser ser gravado, avise quem configurou a gravação ou saia do canal. Dúvidas e pedidos: {{CONTATO_EMAIL}}."),
  // Termos, seção 6: redação aprovada pelo PO e pelo parecer jurídico sem ajuste (4.12). v1.0 sem a feature 0001.
  DIREITOS_MUSICAS_GERADAS: trecho('P11', 'direito autoral das músicas geradas',
    'Os direitos e limites de uso das músicas geradas pelo Gemini ou por outros provedores seguem os termos de cada provedor. Músicas geradas por modelos locais seguem as licenças desses modelos. Cabe a você verificar esses termos antes de usar as músicas, inclusive para fins comerciais.'),
  ENCARREGADO: trecho('P04', 'encarregado',
    "O encarregado atua como canal de comunicação entre o controlador, os titulares dos dados e a Agência Nacional de Proteção de Dados (ANPD), recebendo pedidos, reclamações e comunicações pelo e-mail {{CONTATO_EMAIL}}."),
  // Adendos 2 e 4 do parecer: 4.8 sem país, com servidor e banco no Brasil, mídias na conta de armazenamento do usuário
  // (possivelmente fora do país) e a frase do CrowdSec antes do contato. Risco Limited Use do Google: médio-alto, aceito
  // pelo Diogo (parecer final, F.7).
  SALVAGUARDAS_TRANSFERENCIA: trecho('P05', 'salvaguardas da transferência internacional',
    "Transferência internacional de dados. Os dados pessoais guardados no servidor e no banco de dados da PIA, como a sua conta, as conversas e configurações sincronizadas e os metadados, ficam no Brasil. Outros dados, como imagens e áudios, inclusive gravações de voz, que também são dados pessoais, podem ficar ou ser tratados fora do Brasil. Para que o serviço funcione, alguns dados passam por fornecedores que podem tratá-los no exterior. O Google faz o login, recebe as suas mídias no seu Google Drive e dá acesso ao Gmail e à Agenda quando você conecta essas integrações. A Microsoft dá acesso a e-mail, agenda e arquivos quando você conecta essa integração. O Gemini, do Google, e a Groq processam as mensagens e, quando você usa a transcrição de voz, o áudio a transcrever, por modelos de linguagem. O Discord transmite o áudio das chamadas de voz gravadas pelo bot. As mídias, como imagens e áudios, ficam na conta de armazenamento que você mesmo conecta, como o seu Google Drive ou o Object Storage que você configura, e podem estar fora do Brasil, conforme as regras desse provedor. A PIA não contrata armazenamento de mídia fora do país. Essas transferências acontecem porque são necessárias para prestar o serviço que você pediu, nos termos do art. 33, inciso IX, combinado com o art. 7º, inciso V, da LGPD. Cada fornecedor trata os dados conforme os próprios termos de uso e políticas de privacidade, publicados em seus sites. A ferramenta de segurança do servidor (CrowdSec) envia ao fornecedor dela, que pode tratá-los no exterior, os endereços IP que tentaram abusar do serviço, com a data, a hora e o tipo de ataque, para manter uma lista compartilhada de endereços maliciosos. Esse envio tem como base o legítimo interesse em proteger o serviço e segue as garantias previstas nos termos desse fornecedor. Se quiser saber mais sobre essas transferências, escreva para {{CONTATO_EMAIL}}."),
  ORIGEM_TREINAMENTO_MIDIA: trecho('P11', 'dados do Drive e das APIs do Google fora do treinamento',
    "Gravações de voz, músicas e capturas que a PIA envia ao seu Google Drive não são lidas de volta do Drive para treinar modelos, nem para qualquer outra finalidade além de prestar o serviço que você pediu. A PIA não usa dados obtidos pelas APIs do Google, inclusive os derivados deles, para criar, treinar ou melhorar modelos de IA."),
  // Adendo 2 do parecer, 5.3, 2º item da Retenção (prazo de 15 dias, confirmado pelo Diogo). Trecho jurídico como os
  // demais: revisado:true desde o release legal v1.0 (2026-11-17).
  EXCLUSAO_CONTA_PRAZO: trecho('P10', 'prazo de exclusão da conta',
    "Quando você pede a exclusão da conta pelo e-mail {{CONTATO_EMAIL}}, apagamos esses dados do servidor, inclusive as gravações pendentes de envio, em até 15 dias contados do pedido. Não há cópia de segurança (backup) do banco de dados, então nenhuma cópia desses dados fica guardada depois da exclusão."),
  // Adendo 4 do parecer, 5.9 (substitui a do Adendo 2): informa os termos de cada provedor, sem prometer que eles não
  // treinam. Rótulo "Provedores de LLM escolhidos por você" e a lista ficam no HTML.
  PROVEDORES_LLM: trecho('P10', 'provedores de LLM',
    "Quando o assistente lê o seu Gmail, Google Drive, Google Agenda ou dados da sua conta Microsoft para atender a um pedido seu, ele envia ao provedor de modelo de linguagem que você escolheu o conteúdo necessário para gerar a resposta. A chave de API e a conta no Gemini ou na Groq são suas: você as cria no site do provedor e as cadastra na PIA. A PIA não usa esse conteúdo para treinar os próprios modelos. O que o provedor faz com o conteúdo depende dos termos da conta que você usa nele, que são aceitos por você diretamente com esse provedor. Na camada gratuita do Gemini, por exemplo, o Google pode usar o conteúdo enviado para melhorar os produtos dele, inclusive com revisão humana. Pelos termos do próprio Google, isso não ocorre na camada paga, e o Ollama roda no seu próprio computador. Antes de usar a PIA com Gmail, Drive, Agenda ou Microsoft, confira os termos do provedor de IA escolhido. Se não quiser que esse conteúdo possa ser usado pelo provedor, use uma camada paga ou o Ollama local. Esse conteúdo não é guardado pela PIA além do histórico da conversa, que fica no seu computador e, se você usar o perfil compartilhado, é sincronizado de forma cifrada com a PIA Server."),
});

// Helper para trechos de um conjunto novo em rascunho (revisado:false até o parecer dele). Sem uso desde a v2.0.
const rascunho = (pendencia, assunto, texto) => Object.freeze({ texto, revisado: false, pendencia, assunto });

const V1_1 = Object.freeze({
  ...V1_0,
  // Seção 3: dados da conta Suno (src/db.js, suno_accounts). Parecer da v1.1 (feature 0004), seção 2, item 1: aprovado.
  DADOS_CONTA_SUNO: trecho('F2-09', 'dados da conta Suno',
    'De cada conta Suno que você conecta: o identificador, o e-mail e o nome da conta no Suno, o apelido que você dá a ela, os escopos autorizados e os tokens de acesso, que são guardados cifrados.'),
  // Seção 3: R2 do parecer da v1.1 (seção 2, item 2), texto literal. Aprovado (revisado:true):
  // decisão do Diogo de publicar com os textos do parecer.
  HISTORICO_GERACOES: trecho('F2-09', 'histórico de gerações de música',
    'Histórico de gerações de música: o prompt, a letra, o título, a duração, o estado e as faixas de cada geração. Nas gerações pelo Suno, também o nome da conta Suno usada e os links das músicas no Suno, que ficam só no servidor. Nas gerações locais e pelo Gemini, não guardamos o áudio nem link.'),
  // Seção 8: proxy em stream, sem gravar em disco (src/suno_audio.js). Parecer da v1.1, seção 2, item 3: aprovado.
  AUDIO_SUNO: trecho('F2-09', 'áudio do Suno não guardado',
    'O áudio das músicas do Suno não é guardado na PIA Server: quando você baixa uma faixa, o servidor busca o áudio no Suno pelo link guardado no histórico e o repassa ao seu computador, sem gravar o arquivo.'),
  // Seção 8: R4 do parecer da v1.1 (seção 2, item 4), texto literal, aprovado (revisado:true).
  DESCONEXAO_SUNO: trecho('F2-09', 'desconexão da conta Suno',
    'Desconectar uma conta Suno apaga do servidor os tokens e os dados dessa conta. Sem os tokens, a PIA deixa de conseguir usar essa conta, mas a autorização dada no próprio Suno não é revogada pela PIA: se quiser, revogue-a na sua conta Suno. O histórico de gerações continua na sua conta PIA, com o apelido, o nome ou o e-mail da conta Suno que foi usada, e você pode excluir cada item.'),
  // Seção 4: O1 do parecer da v1.1, Alternativa A (seção 3.3), decisão do Diogo: dados da conta Suno e prompts, letras e
  // títulos do histórico de gerações fora do treino. Texto literal, aprovado (revisado:true). Músicas: Caminho A.
  TREINAMENTO_CONTA_SUNO: trecho('P11', 'dados da conta Suno e histórico de gerações fora do treinamento',
    'A PIA não usa para treinar modelos os dados da sua conta Suno (identificador, e-mail, nome e tokens) nem os prompts, as letras e os títulos guardados no histórico de gerações de música, inclusive os das gerações pelo Suno, pelo Gemini e pelos modelos locais. Se você escrever um prompt ou uma letra numa conversa com o assistente, esse texto segue as regras das conversas descritas acima.'),
  // Seção 7 (4.8): texto final da v1.0 com a frase do Suno, sem país (CA28). Parecer da v1.1, seção 2, item 6: aprovado.
  SALVAGUARDAS_TRANSFERENCIA: trecho('P05', 'salvaguardas da transferência internacional',
    'Transferência internacional de dados. Os dados pessoais guardados no servidor e no banco de dados da PIA, como a sua conta, as conversas e configurações sincronizadas e os metadados, ficam no Brasil. Outros dados, como imagens e áudios, inclusive gravações de voz, que também são dados pessoais, podem ficar ou ser tratados fora do Brasil. Para que o serviço funcione, alguns dados passam por fornecedores que podem tratá-los no exterior. O Google faz o login, recebe as suas mídias no seu Google Drive e dá acesso ao Gmail e à Agenda quando você conecta essas integrações. A Microsoft dá acesso a e-mail, agenda e arquivos quando você conecta essa integração. O Gemini, do Google, e a Groq processam as mensagens e, quando você usa a transcrição de voz, o áudio a transcrever, por modelos de linguagem. O Discord transmite o áudio das chamadas de voz gravadas pelo bot. O Suno recebe o prompt e a letra quando você gera músicas com a sua conta Suno conectada. As mídias, como imagens e áudios, ficam na conta de armazenamento que você mesmo conecta, como o seu Google Drive ou o Object Storage que você configura, e podem estar fora do Brasil, conforme as regras desse provedor. A PIA não contrata armazenamento de mídia fora do país. Essas transferências acontecem porque são necessárias para prestar o serviço que você pediu, nos termos do art. 33, inciso IX, combinado com o art. 7º, inciso V, da LGPD. Cada fornecedor trata os dados conforme os próprios termos de uso e políticas de privacidade, publicados em seus sites. A ferramenta de segurança do servidor (CrowdSec) envia ao fornecedor dela, que pode tratá-los no exterior, os endereços IP que tentaram abusar do serviço, com a data, a hora e o tipo de ataque, para manter uma lista compartilhada de endereços maliciosos. Esse envio tem como base o legítimo interesse em proteger o serviço e segue as garantias previstas nos termos desse fornecedor. Se quiser saber mais sobre essas transferências, escreva para {{CONTATO_EMAIL}}.'),
  // Termos, seção 6: R6 do parecer da v1.1 (seção 2, item 7, resolve a D8), texto literal, aprovado (revisado:true).
  DIREITOS_MUSICAS_GERADAS: trecho('P11', 'direito autoral das músicas geradas',
    'Os direitos e limites de uso das músicas geradas pelo Suno, pelo Gemini ou por outros provedores seguem os termos de cada provedor e o plano que você tem nele. No Suno, por exemplo, músicas feitas no plano gratuito só podem ser usadas para fins pessoais e não comerciais, conforme os termos do Suno. A PIA não concede direitos sobre essas músicas. Músicas geradas por modelos locais seguem as licenças desses modelos. Cabe a você verificar esses termos antes de usar as músicas, inclusive para fins comerciais.'),
});

// v2.0 da Política (2026-12-27): podcast das sessões, e-mail público no RSS e perfis de voz. NÃO teve parecer do Advogado:
// publicada por decisão da Fabiana em 27/12/2026 (docs/legal.md). Aqui, revisado:true registra essa decisão, não um parecer.
// Publicado sem parecer, por decisão registrada em docs/legal.md.
const semParecer = (pendencia, assunto, texto) => Object.freeze({ texto, revisado: true, pendencia, assunto });
const V2_0 = Object.freeze({
  ...V1_1,
  PODCAST_DADOS: semParecer('V2', 'dados do podcast',
    'Quando você usa a PIA para publicar o podcast das suas sessões, ela transcreve as falas e gera legendas, resumo e a lista de quem participou, com os nomes ou apelidos que você cadastra para o narrador, os jogadores e os personagens, inclusive de pessoas que não usam a PIA. O texto da sessão é enviado ao Gemini para gerar o resumo. O áudio final, a transcrição, as legendas e o resumo são publicados no armazenamento que você configura e ficam acessíveis a qualquer pessoa.'),
  PODCAST_EMAIL_RSS: semParecer('V2', 'e-mail público no RSS',
    'O e-mail da sua conta da PIA aparece como e-mail do dono no RSS de cada podcast que você publica. O RSS é público: aplicativos de podcast e qualquer pessoa podem ler e guardar esse e-mail.'),
  PODCAST_TRECHOS_AUDIO: semParecer('V2', 'trechos de áudio para conferência',
    'Para sessões que só têm o áudio completo, a PIA separa as falas por voz. Enquanto você não confirma quem é cada uma, ela guarda trechos de cerca de 10 segundos e os números calculados para distinguir as vozes.'),
  PERFIL_DE_VOZ: semParecer('V2', 'perfil de voz (dado biométrico)',
    'Perfil de voz: uma sequência de números calculada a partir da fala de uma pessoa, guardada com o nome que você confirma, para uso nas próximas sessões. Ele é um dado pessoal sensível (biométrico). A PIA só guarda o perfil das pessoas que consentiram, inclusive das que não usam a PIA, e cada uma pode retirar o consentimento a qualquer momento pelo e-mail {{CONTATO_EMAIL}}. Sem o perfil, a ferramenta continua funcionando, e você escolhe os nomes em cada sessão.'),
  PERFIL_DE_VOZ_FINALIDADE: semParecer('V2', 'finalidade do perfil de voz',
    'O perfil de voz serve apenas para sugerir quem está falando nas próximas sessões da sua própria conta. Ele não é usado para autenticar pessoas, não é comparado com vozes de outras contas, não é compartilhado com terceiros e não é usado para treinar modelos de IA.'),
  PERFIL_DE_VOZ_BASE_LEGAL: semParecer('V2', 'base legal do perfil de voz',
    'consentimento específico e destacado da pessoa (art. 11, inciso I, da LGPD), para guardar o perfil de voz.'),
  PODCAST_RETENCAO: semParecer('V2', 'retenção dos dados do podcast',
    'Os trechos de áudio e os números usados para conferir as vozes são apagados do banco de dados quando os arquivos da sessão são publicados ou, no máximo, depois de 30 dias sem uso. Os perfis de voz ficam guardados até a pessoa retirar o consentimento, você pedir a eliminação ou a conta ser excluída. Os arquivos publicados no seu armazenamento não são apagados com a conta.'),
});

export const JURIDICO = Object.freeze({ '1.0': V1_0, '1.1': V1_1, '2.0': V2_0 });
