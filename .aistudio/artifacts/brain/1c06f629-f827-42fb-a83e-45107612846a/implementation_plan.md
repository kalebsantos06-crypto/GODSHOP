# Integração do Sistema de Pagamento Mercado Pago — GODSHOP

Este plano detalha a adição do sistema de pagamento integrado via **Mercado Pago (Checkout Transparente)** ao fluxo já existente do GodShop, garantindo que o pagamento da entrada seja liberado exclusivamente após a assinatura eletrônica do documento, processado sem exposição de credenciais secretas ou dados de cartão, e confirmado de forma oficial pelo servidor.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> As decisões abaixo consolidam as escolhas alinhadas na etapa de esclarecimento e preservam integralmente o fluxo, os dados e a identidade visual atuais do GodShop.

- **Formato do Checkout (Confirmado)**: **Checkout Transparente na tela da GodShop** utilizando o Payment Brick oficial do Mercado Pago dentro do portal do cliente após a assinatura do termo (PIX com QR Code/Copia e Cola na tela e Cartão de Crédito/Débito tokenizados).
- **Confirmação e Webhooks (Confirmado)**: **Rota Express no backend com consulta ativa na API** — recebimento oficial de notificações via webhook com validação de assinatura HMAC (`x-signature`) somado à consulta ativa na API do Mercado Pago para garantir aprovação mesmo em ambientes de desenvolvimento ou reconexão.
- **Vendas sem Entrada Definida (Confirmado)**: **Não exigir pagamento online quando a entrada for zero** (`R$ 0,00`), mantendo o fluxo atual de garantia/assinatura sem bloqueios extras para vendas sem entrada.
- **Segurança & PCI**: Nenhuma informação de cartão (número completo ou CVV) transita ou é armazenada no aplicativo ou banco de dados; tokens secretos ficam restritos ao servidor backend e o valor cobrado é travado no servidor a partir da venda registrada.

---

## 1. Visão Geral e Conceito Central

- **O que faz**: Conecta a etapa final do termo de garantia assinado ao pagamento automático da **Entrada** definida pelo administrador na venda, atualizando em tempo real o status financeiro da venda no painel administrativo.
- **Público-alvo**:
  - **Clientes finais**: acessam o mesmo link de assinatura já enviado pela loja, conferem o aparelho, assinam o documento e visualizam imediatamente a etapa de pagamento da entrada sem redigitar nenhum dado da compra.
  - **Administradores da loja**: acompanham na listagem e detalhes de vendas o ciclo completo (`Aguardando assinatura` → `Aguardando pagamento` → `Pagamento aprovado`), com ID da transação Mercado Pago, método utilizado, data/hora e valor recebido.
- **Valor Principal**: Elimina cobranças manuais paralelas e evita que pedidos sejam liberados antes da assinatura do contrato e da confirmação financeira real do Mercado Pago.

---

## 2. Experiência do Usuário & Design Visual

### Fluxo Completo do Cliente (Sem Recriar Telas Existentes)

```
┌───────────────────────────┐
│ 1. Acesso ao Link Único   │  Cliente abre o documento de garantia/contrato
│    (Portal de Assinatura) │  com dados do aparelho, total, entrada e saldo.
└─────────────┬─────────────┘
              │
              ▼
┌───────────────────────────┐
│ 2. Bloqueio Pré-Assinatura│  Painel exibe: PAGAMENTO BLOQUEADO
│                           │  "Assine o documento abaixo para liberar."
└─────────────┬─────────────┘
              │ (Cliente assina e confirma)
              ▼
┌───────────────────────────┐
│ 3. Verificação da Entrada │───(Entrada = R$ 0,00)──▶ Assinatura concluída
└─────────────┬─────────────┘                          (sem cobrança online)
              │ (Entrada > R$ 0,00)
              ▼
┌───────────────────────────┐
│ 4. PAGAMENTO LIBERADO     │  Exibe bloco "PAGAMENTO DA ENTRADA"
│    Checkout Transparente  │  Valor travado (ex: R$ 2.000,00)
│                           │  Meios: PIX · Cartão Crédito · Cartão Débito
└─────────────┬─────────────┘
              │
       ┌──────┴──────┐
       ▼             ▼
┌────────────┐ ┌─────────────────┐
│ PIX Inline │ │ Cartão Seguro   │
│ QR Code +  │ │ Tokenizado pelo │
│ Copia/Cola │ │ SDK MercadoPago │
└─────┬──────┘ └────────┬────────┘
      └────────┬────────┘
               ▼
┌───────────────────────────┐
│ 5. Confirmação Real       │  Backend valida Webhook + Consulta API MP
│    PAGAMENTO APROVADO     │  Atualiza tela do cliente e painel da loja
└───────────────────────────┘
```

### Diretrizes Visuais e Ergonomia (Alinhadas ao Sistema Existente)

- **Preservação da Identidade GodShop**: O módulo de pagamento no portal público adota exatamente a mesma linguagem visual clara e confiável da tela de assinatura (superfícies brancas com bordas sutis de 1px, azul institucional como acento de ação primária, verde esmeralda exclusivo para confirmação de assinatura e pagamento aprovado, e âmbar/vermelho reservados a alertas reais de pendência ou bloqueio).
- **Hierarquia Tipográfica e Números Tabulares**: Todos os valores monetários (`Valor total`, `Entrada`, `Saldo`, `Valor a pagar agora`), datas, horários e IDs de transação utilizam algarismos tabulares (`tabular-nums`) ou fonte monoespaçada para alinhamento preciso em cartões e tabelas, evitando qualquer variação visual durante atualizações de estado.
- **Disciplina de Status e Metadados**:
  - Os três estágios de status (`Aguardando assinatura`, `Aguardando pagamento`, `Pagamento aprovado`) combinam cor semântica com rótulo textual explícito e ícone funcional para garantir acessibilidade além da cor.
  - Metadados secundários (método escolhido, data/hora de compensação, ID da transação) são exibidos em linhas limpas com separadores tipográficos (`·` ou `/`), sem acúmulo de cápsulas empilhadas.
- **Experiência Mobile-First para Pagamento da Entrada**:
  - O cartão **PAGAMENTO DA ENTRADA** aparece imediatamente após a confirmação da assinatura com área de toque confortável ($\ge 44\text{px}$ nos botões de copiar código PIX, atualizar status e finalizar pagamento).
  - Quando o cliente escolhe **PIX**, o QR Code e o botão de **Copiar Código PIX** aparecem na própria tela com feedback imediato e verificação periódica automática de aprovação enquanto o cliente conclui a transferência no aplicativo do banco.

### Seção `PAGAMENTO` no Painel Administrativo de Vendas

- Na visualização administrativa das vendas existentes, será adicionada uma seção dedicada **PAGAMENTO** (e indicador visual na linha/cartão da venda), sem remover nem alterar os controles de parcelas, carnê, quitação ou garantia já existentes:
  - **Antes da assinatura**: Status `Aguardando assinatura` (amarelo), bloqueando qualquer liberação.
  - **Após assinatura (com entrada > 0)**: Status `Aguardando pagamento` (azul), exibindo `Valor total`, `Entrada`, `Saldo`, `Forma de pagamento: —`, `ID Mercado Pago: —` e botão para consultar/sincronizar status manualmente na API do Mercado Pago.
  - **Após confirmação oficial**: Status `Pago` / `Pagamento aprovado` (verde), exibindo `Valor recebido`, `Forma` (ex: Pix, Cartão de Crédito), `ID Mercado Pago`, `Data/Hora` e `Identificador da transação`.

---

## 3. Principais Decisões de Produto e Trade-Offs

- **Decisão 1: Cálculo Autoritativo do Valor no Servidor**
  - *Abordagem escolhida*: O frontend exibe o valor da entrada apenas para leitura e envia exclusivamente o identificador da venda e os dados tokenizados do pagamento; o servidor backend busca o registro oficial da venda (Supabase / base sincronizada), confirma que o documento possui assinatura válida (`signed_at` / `signature_data` presentes) e impõe o `transaction_amount = sale.down_payment` diretamente na chamada à API do Mercado Pago.
  - *Por quê*: Garante que o cliente nunca consiga adulterar o valor da entrada ou burlar o bloqueio pré-assinatura via manipulação do navegador.
  - *Alternativas descartadas*: Confiar no `transaction_amount` enviado pelo formulário do cliente (risco grave de fraude).

- **Decisão 2: Confirmação Dupla (Webhook + Consulta Ativa)**
  - *Abordagem escolhida*: O servidor expõe um endpoint de webhook oficial com verificação criptográfica HMAC (`x-signature` + `x-request-id`) que consulta o pagamento real via SDK do Mercado Pago antes de gravar a aprovação. Complementarmente, o frontend e o painel administrativo podem acionar uma rota de consulta ativa que verifica o status diretamente na API oficial do Mercado Pago caso o webhook ainda não tenha chegado (muito útil em testes locais ou redes com latência).
  - *Por quê*: Nunca aprova um pedido apenas por redirecionamento de interface, enquanto resolve cenários onde webhooks locais exigem túnel ou demoram alguns segundos.
  - *Alternativas descartadas*: Aprovar com base no retorno do componente visual no navegador (inseguro) ou depender exclusivamente de webhook sem consulta ativa (dificulta testes sem túnel público).

- **Decisão 3: Persistência Compatível com Supabase e Sincronização Existente**
  - *Abordagem escolhida*: Armazenar os novos metadados financeiros de pagamento (`payment_status`, `mp_payment_id`, `mp_transaction_id`, `mp_payment_method`, `mp_paid_amount`, `mp_paid_at`, `mp_status_detail`) tanto na tabela de vendas quanto no documento público e no sincronizador local, acompanhados de script SQL idempotente (`ADD COLUMN IF NOT EXISTS`) para o Supabase e sanitização segura caso o administrador ainda não tenha rodado a migração no banco remoto.
  - *Por quê*: Preserva 100% dos registros existentes e impede falhas de schema (`PGRST204`) em instalações APK/EXE/Web caso a tabela remota seja atualizada após a publicação do código.

---

## 4. Arquitetura Técnica e Estratégia de Dados *(Referência Técnica)*

### Diagrama de Arquitetura e Fluxo de Pagamento

```
┌─────────────────────────────────────────────────────────────────────────┐
│ FRONTEND (Portal Público de Assinatura + Painel Administrativo Web/EXE) │
│                                                                         │
│  [Verificação de Assinatura] ──▶ Não assinado: "PAGAMENTO BLOQUEADO"    │
│           │                                                             │
│      (Assinado & Entrada > 0)                                           │
│           ▼                                                             │
│  [Componente Checkout Transparente] ──(Carrega Public Key via API)      │
│    • Exibe Resumo Automático (Produto, Total, Entrada Travada, Saldo)   │
│    • Mercado Pago Payment Brick (PIX / Crédito / Débito tokenizado)     │
│    • Exibição inline de QR Code PIX + Polling seguro de status          │
└───────────────────┬──────────────────────────────────▲──────────────────┘
                    │ POST (saleId + token/método)     │ Polling / Realtime
                    ▼                                  │
┌──────────────────────────────────────────────────────┴──────────────────┐
│ SERVIDOR EXPRESS BACKEND (Segredos e Regras de Negócio)                 │
│                                                                         │
│  1. GET  /api/mercadopago/config         → Retorna Public Key + Ambiente│
│  2. POST /api/mercadopago/process-payment                               │
│     • Valida existência da venda e presença obrigatória da assinatura   │
│     • Trava valor = sale.down_payment (> 0)                             │
│     • Envia pagamento via SDK oficial `mercadopago` com Idempotency Key │
│  3. POST /api/mercadopago/webhook                                       │
│     • Valida assinatura HMAC `x-signature` com `MERCADOPAGO_WEBHOOK_SECRET`
│     • Consulta status oficial na API Mercado Pago (`payment.get`)       │
│  4. GET  /api/mercadopago/status/:saleId → Consulta ativa oficial na API│
│                                                                         │
│  [Atualizador Unificado de Venda]                                       │
│     • Grava status, ID MP, método, valor pago, data/hora e transação    │
└───────────────────┬─────────────────────────────────────────────────────┘
                    │ PATCH / Upsert (Service / REST)
                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ CAMADA DE DADOS E SINCRONIZAÇÃO (Supabase + Fallback Cloud JSON)        │
│  • Tabela `sales` (lida pelo painel admin APK/EXE/Web em tempo real)    │
│  • Tabela `public_sales` (lida pelo link público do cliente)            │
│  • Eventos Realtime atualizam automaticamente o painel da loja          │
└─────────────────────────────────────────────────────────────────────────┘
```

### Modelo de Dados e Campos de Pagamento na Venda

Cada venda passa a suportar os campos financeiros estruturados para rastreio da entrada sem alterar parcelas ou carnês existentes:
- `payment_status`: `'awaiting_signature' | 'awaiting_payment' | 'approved' | 'rejected' | 'not_required'` (derivado automaticamente de assinatura + entrada caso ainda esteja nulo em vendas antigas).
- `mp_payment_id`: ID numérico/textual oficial do pagamento gerado no Mercado Pago.
- `mp_transaction_id`: Identificador de transação / autorização / código E2E quando disponível.
- `mp_payment_method`: Meio efetivo confirmado pelo Mercado Pago (ex.: `pix`, `credit_card`, `debit_card`).
- `mp_payment_method_label`: Rótulo amigável para exibição no painel (`Pix`, `Cartão de Crédito`, `Cartão de Débito`).
- `mp_paid_amount`: Valor efetivamente recebido e confirmado pelo Mercado Pago.
- `mp_paid_at`: Data e hora exatas da aprovação retornadas pelo Mercado Pago.
- `mp_pix_qr_code` / `mp_pix_qr_code_base64` / `mp_ticket_url`: Dados temporários para exibição do QR Code PIX ao cliente enquanto aguarda compensação.

### Mapeamento de Estados e Interações

1. **Bloqueio de Segurança Pré-Assinatura**:
   - Enquanto `signature_data` e `signed_at` estiverem vazios, tanto a interface quanto o endpoint de pagamento retornam bloqueio explícito (`PAGAMENTO BLOQUEADO` / HTTP `403`).
2. **Liberação Automática Pós-Assinatura**:
   - Ao finalizar a assinatura, se `down_payment > 0`, a interface revela o bloco **PAGAMENTO LIBERADO** com o resumo travado da compra e inicializa o Checkout Transparente do Mercado Pago.
   - Caso a venda já possua pagamento pendente via PIX gerado anteriormente e ainda válido, exibe o QR Code existente e retoma a verificação automática de confirmação.
3. **Processamento e Confirmação Oficial**:
   - Para cartão aprovado instantaneamente pela API do Mercado Pago ou para PIX confirmado via webhook/consulta ativa, o backend valida o status `approved`, registra todos os comprovantes na venda (Supabase + armazenamento local do servidor) e dispara atualização no cliente e no painel administrativo.
4. **Painel Administrativo de Vendas**:
   - Exibe o bloco **PAGAMENTO** em um modal/gaveta de detalhes ou cartão expansível da venda selecionada e um indicador objetivo de status na lista de vendas (`Aguardando assinatura`, `Aguardando pagamento`, `Pago`), além de botão de verificação ativa para sincronizar o status com o Mercado Pago a qualquer momento.
5. **Configuração Sandbox e Produção**:
   - Variáveis de ambiente dedicadas (`.env.example` documentado e guia passo a passo): `MERCADOPAGO_ACCESS_TOKEN`, `VITE_MERCADOPAGO_PUBLIC_KEY` (ou `MERCADOPAGO_PUBLIC_KEY`), `MERCADOPAGO_WEBHOOK_SECRET` e `MERCADOPAGO_ENV` (`sandbox` ou `production`).
