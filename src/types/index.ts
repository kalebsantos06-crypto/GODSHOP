
export interface Product {
  id: string;
  name: string;
  category: string;
  description?: string;
  buy_price: number;
  sell_price?: number;
  cost_price?: number;
  stock_quantity: number;
  supplier_id?: string;
  supplier?: string;
  status: 'disponivel' | 'vendido';
  details?: any;
  created_at?: string;
  updated_at?: string;
}

export interface iPhone {
  id: string;
  model: string;
  storage: string;
  ram?: string;
  color: string;
  buy_price: number;
  sell_price?: number;
  cost_price?: number;
  battery_health?: number | string;
  imei?: string;
  supplier_id?: string;
  supplier?: string;
  buy_date?: string;
  status: 'disponivel' | 'vendido';
  condition: 'lacrado_3m' | 'lacrado_6m' | 'lacrado_1ano' | 'lacrado' | 'seminovo_3m' | 'seminovo_6m' | 'seminovo_1ano' | 'seminovo' | string;
}

export interface Client {
  id: string;
  name: string;
  phone: string;
  cpf?: string;
  birth_date?: string;
  email?: string;
  address?: string;
  street?: string;
  number?: string;
  neighborhood?: string;
  complement?: string;
  city?: string;
  state?: string;
  documento_url?: string;
  foto_cliente_url?: string;
  foto_cliente_capturada_em?: string;
  assinatura_base64?: string;
  token_cadastro?: string;
  token_utilizado?: boolean;
  token_expira_em?: string;
  security_uuid?: string;
  security_ip?: string;
  security_browser?: string;
  security_os?: string;
  security_device?: string;
  security_user?: string;
  created_at?: string;
  updated_at?: string;
}

export interface Supplier {
  id: string;
  name: string;
  contact?: string;
  phone?: string;
  cnpj?: string;
  cpf?: string;
  ie?: string;
  type?: string;
}

export interface Console {
  id: string;
  name?: string;
  model: string;
  version?: string;
  ram?: string;
  buy_price: number;
  sell_price?: number;
  cost_price?: number;
  serial_number?: string;
  supplier?: string;
  supplier_id?: string;
  buy_date?: string;
  status: 'disponivel' | 'vendido';
  condition: 'lacrado_3m' | 'lacrado_6m' | 'lacrado_1ano' | 'lacrado' | 'seminovo_3m' | 'seminovo_6m' | 'seminovo_1ano' | 'seminovo' | string;
  category?: string;
}

export interface SaleItem {
  type: 'iphone' | 'console' | 'gift' | 'accessory' | 'product';
  id: string;
  name: string;
  price: number;
  quantity?: number;
  cost_price?: number;
}

export interface DeliveryChecklist {
  condition: 'lacrado' | 'seminovo' | string;
  marks_of_use: string;
  accessories: {
    box: boolean;
    charger: boolean;
    cable: boolean;
    manual: boolean;
    others: string;
    // For consoles
    controls?: number;
    hdmi_cable?: boolean;
    power_cable?: boolean;
  };
  observations?: string;
}

export interface WarrantyHistory {
  id: string;
  sale_id: string;
  entry_date: string;
  description: string;
  technical_evaluation?: string;
  diagnosis?: string;
  resolution?: string;
  status: 'Solicitação recebida' | 'Em avaliação técnica' | 'Aguardando providência' | 'Em reparo' | 'Concluído' | 'Produto devolvido';
  return_date?: string;
  notes?: string;
  created_at: string;
  updated_at?: string;
}

export type PromissoryMode = 'per_installment' | 'single';

export interface PromissoryCreditorConfig {
  name: string;
  representative?: string;
  document?: string;
  phone?: string;
  email?: string;
  address?: string;
  cityState?: string;
}

export interface PromissoryConfig {
  mode: PromissoryMode;
  includePaidInstallments?: boolean;
  singleDueDate?: string;
  creditorOverride?: Partial<PromissoryCreditorConfig>;
}

export interface PromissoryNoteItem {
  id: string;
  noteNumber: string;
  totalNotes: number;
  installmentIndex: number;
  isSingleNote: boolean;
  amount: number;
  amountExtenso: string;
  dueDate: string;
  issueDate: string;
  status: 'pending' | 'fully_paid';
  isPaid: boolean;
  paidAmount?: number;
  saleId: string;
  warrantyTermId: string;
  version: number;
  creditor: PromissoryCreditorConfig;
  debtor: {
    id?: string;
    name: string;
    cpf?: string;
    phone?: string;
    email?: string;
    address?: string;
  };
  productSummary: {
    title: string;
    items: Array<{
      name: string;
      identifier?: string;
      condition?: string;
      details?: string;
    }>;
  };
  saleSummary: {
    saleDate: string;
    totalPrice: number;
    downPayment: number;
    financedBalance: number;
    paymentMethod: string;
    installmentsCount: number;
    installmentFrequency: string;
  };
}

export interface PromissoryBundle {
  hasPromissory: boolean;
  reason: string;
  validationErrors: string[];
  mode: PromissoryMode;
  includePaidInstallments: boolean;
  saleId: string;
  warrantyTermId: string;
  version: number;
  issueDate: string;
  sellPrice: number;
  downPayment: number;
  financedBalance: number;
  totalPendingDebt: number;
  installmentsCount: number;
  installmentFrequency: string;
  notes: PromissoryNoteItem[];
  creditor: PromissoryCreditorConfig;
  documentHash: string;
  canonicalPayload: string;
}

export interface PromissoryExpressConsent {
  confirmed: boolean;
  text: string;
  confirmedAt: string;
  documentVersion: number;
  documentHash: string;
}

export interface DocumentFormalizationRecord {
  formalizationId: string;
  version: number;
  saleId: string;
  clientId?: string;
  warrantyTermId: string;
  promissoryNoteIds: string[];
  documentHash: string;
  signedAt: string;
  signedIp?: string;
  signerName: string;
  signatureData: string;
  client_photo?: string;
  client_photo_captured_at?: string;
  witness1_name?: string | null;
  witness1_cpf?: string | null;
  witness1_signature?: string | null;
  witness2_name?: string | null;
  witness2_cpf?: string | null;
  witness2_signature?: string | null;
  expressConsent?: PromissoryExpressConsent;
  financialSnapshot: {
    sellPrice: number;
    downPayment: number;
    financedBalance: number;
    installmentsCount: number;
    installmentFrequency: string;
    firstInstallmentDate?: string | null;
    mode: PromissoryMode;
    notes: Array<{
      id: string;
      installmentIndex: number;
      amount: number;
      dueDate: string;
    }>;
  };
  bundleSnapshot?: PromissoryBundle;
  status: 'active' | 'superseded';
  supersededAt?: string;
  supersededReason?: string;
}

export interface Sale {
  id: string;
  warranty_term_id?: string;
  iphone_id?: string;
  console_id?: string;
  product_id?: string;
  item_name?: string;
  items?: SaleItem[];
  client_id: string;
  client_name?: string;
  client?: any;
  sell_price: number;
  payment_method: string;
  sale_date: string;
  installments?: number;
  installment_frequency?: 'Semanal' | 'Quinzenal' | 'Mensal';
  down_payment?: number;
  first_installment_date?: string;
  signature_data?: string;
  signed_at?: string;
  signed_ip?: string;
  client_photo?: string;
  client_photo_captured_at?: string;
  installments_paid?: number;
  custom_payments?: string | Record<number, number>;
  witness1_name?: string;
  witness1_cpf?: string;
  witness1_signature?: string;
  witness2_name?: string;
  witness2_cpf?: string;
  witness2_signature?: string;
  delivery_checklist?: DeliveryChecklist;
  warranty_months?: number;
  promissory_config?: PromissoryConfig;
  document_version?: number;
  formalization_snapshot?: DocumentFormalizationRecord;
  formalization_history?: DocumentFormalizationRecord[];
}

export interface PriceTableItem {
  id: string;
  category: 'iphone' | 'console';
  model: string;
  version?: string;
  storage: string;
  color?: string;
  condition?: string;
  price: number;
  price_usd?: number;
}

export interface GiftOrAccessory {
  id: string;
  name: string;
  category: 'capas' | 'peliculas' | 'carregadores' | 'fones' | 'mimos' | 'cabos' | 'outros' | string;
  type: 'brinde' | 'acessorio' | 'ambos';
  stock_quantity: number;
  cost_price: number;
  sell_price: number;
  supplier?: string;
  description?: string;
  created_at?: string;
  updated_at?: string;
}

export interface GiftPurchase {
  id: string;
  item_id?: string;
  item_name: string;
  quantity: number;
  unit_cost: number;
  total_cost: number;
  payment_source: 'saldo_vendas' | 'caixa_loja' | 'outro' | string;
  purchase_date: string;
  supplier?: string;
  notes?: string;
  created_at?: string;
}

export interface GiftDispatch {
  id: string;
  item_id: string;
  item_name: string;
  quantity: number;
  client_id?: string;
  client_name?: string;
  sale_id?: string;
  unit_cost: number;
  total_cost: number;
  dispatch_date: string;
  notes?: string;
  created_at?: string;
}

export interface AccessorySale {
  id: string;
  item_id: string;
  item_name: string;
  quantity: number;
  unit_cost: number;
  unit_sell_price: number;
  total_price: number;
  total_profit: number;
  client_id?: string;
  client_name?: string;
  payment_method: string;
  sale_date: string;
  notes?: string;
  created_at?: string;
}

export interface ProductPhoto {
  id: string;
  name: string;
  data_url: string;
  created_at?: string;
  category?: string;
  blend_mode?: 'none' | 'screen' | 'lighten' | string;
}

export interface Note {
  id: string;
  user_id?: string;
  title: string;
  description: string;
  category: 'Geral' | 'Clientes' | 'Produtos' | 'Vendas' | 'Financeiro' | 'Fornecedores' | 'Compras' | 'Outros';
  priority: 'Baixa' | 'Normal' | 'Alta' | 'Urgente';
  due_date?: string | null;
  due_time?: string | null;
  completed: boolean;
  completed_at?: string | null;
  created_at: string;
  updated_at?: string;
}

export interface NoteChecklistItem {
  id: string;
  note_id: string;
  text: string;
  completed: boolean;
  created_at: string;
  updated_at?: string;
}

export interface NoteAudio {
  id: string;
  note_id: string;
  audio_url: string;
  duration: number;
  created_at: string;
}

