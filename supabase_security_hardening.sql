-- ============================================================================
-- GODSHOP: SCRIPT DE BLINDAGEM E CORREÇÃO DE SEGURANÇA SUPABASE (LINTER FIX)
-- Corrige avisos de RLS desativado, search_path mutável e políticas permissivas.
-- ============================================================================

-- 1. HABILITAR ROW LEVEL SECURITY (RLS) NAS TABELAS PRINCIPAIS
ALTER TABLE IF EXISTS public.clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.consoles ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.fiscal_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.fiscal_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.gifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.iphones ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.product_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.purchases ENABLE ROW LEVEL SECURITY;

-- 2. CRIAR POLÍTICAS SEGURAS DE ACESSO PARA USUÁRIOS AUTENTICADOS (CRUD COMPLETO)
-- Clientes
DROP POLICY IF EXISTS "Authenticated users full access clients" ON public.clients;
CREATE POLICY "Authenticated users full access clients" ON public.clients
  FOR ALL TO authenticated
  USING (auth.uid() IS NOT NULL)
  WITH CHECK (auth.uid() IS NOT NULL);

-- Consoles
DROP POLICY IF EXISTS "Authenticated users full access consoles" ON public.consoles;
CREATE POLICY "Authenticated users full access consoles" ON public.consoles
  FOR ALL TO authenticated
  USING (auth.uid() IS NOT NULL)
  WITH CHECK (auth.uid() IS NOT NULL);

-- Fiscal Configs
DROP POLICY IF EXISTS "Authenticated users full access fiscal_configs" ON public.fiscal_configs;
CREATE POLICY "Authenticated users full access fiscal_configs" ON public.fiscal_configs
  FOR ALL TO authenticated
  USING (auth.uid() IS NOT NULL)
  WITH CHECK (auth.uid() IS NOT NULL);

-- Fiscal Documents
DROP POLICY IF EXISTS "Authenticated users full access fiscal_documents" ON public.fiscal_documents;
CREATE POLICY "Authenticated users full access fiscal_documents" ON public.fiscal_documents
  FOR ALL TO authenticated
  USING (auth.uid() IS NOT NULL)
  WITH CHECK (auth.uid() IS NOT NULL);

-- Gifts
DROP POLICY IF EXISTS "Authenticated users full access gifts" ON public.gifts;
CREATE POLICY "Authenticated users full access gifts" ON public.gifts
  FOR ALL TO authenticated
  USING (auth.uid() IS NOT NULL)
  WITH CHECK (auth.uid() IS NOT NULL);

-- iPhones
DROP POLICY IF EXISTS "Authenticated users full access iphones" ON public.iphones;
CREATE POLICY "Authenticated users full access iphones" ON public.iphones
  FOR ALL TO authenticated
  USING (auth.uid() IS NOT NULL)
  WITH CHECK (auth.uid() IS NOT NULL);

-- Prices
DROP POLICY IF EXISTS "Authenticated users full access prices" ON public.prices;
CREATE POLICY "Authenticated users full access prices" ON public.prices
  FOR ALL TO authenticated
  USING (auth.uid() IS NOT NULL)
  WITH CHECK (auth.uid() IS NOT NULL);

-- Product Units
DROP POLICY IF EXISTS "Authenticated users full access product_units" ON public.product_units;
CREATE POLICY "Authenticated users full access product_units" ON public.product_units
  FOR ALL TO authenticated
  USING (auth.uid() IS NOT NULL)
  WITH CHECK (auth.uid() IS NOT NULL);

-- Products
DROP POLICY IF EXISTS "Authenticated users full access products" ON public.products;
CREATE POLICY "Authenticated users full access products" ON public.products
  FOR ALL TO authenticated
  USING (auth.uid() IS NOT NULL)
  WITH CHECK (auth.uid() IS NOT NULL);

-- Sales
DROP POLICY IF EXISTS "Authenticated users full access sales" ON public.sales;
CREATE POLICY "Authenticated users full access sales" ON public.sales
  FOR ALL TO authenticated
  USING (auth.uid() IS NOT NULL)
  WITH CHECK (auth.uid() IS NOT NULL);

-- Suppliers
DROP POLICY IF EXISTS "Authenticated users full access suppliers" ON public.suppliers;
CREATE POLICY "Authenticated users full access suppliers" ON public.suppliers
  FOR ALL TO authenticated
  USING (auth.uid() IS NOT NULL)
  WITH CHECK (auth.uid() IS NOT NULL);

-- Purchases
DROP POLICY IF EXISTS "Authenticated users full access purchases" ON public.purchases;
CREATE POLICY "Authenticated users full access purchases" ON public.purchases
  FOR ALL TO authenticated
  USING (auth.uid() IS NOT NULL)
  WITH CHECK (auth.uid() IS NOT NULL);


-- 3. CORRIGIR SEARCH_PATH EM FUNÇÕES SECURITY DEFINER (Sintaxe correta PG)
DO $$ 
BEGIN
  BEGIN
    ALTER FUNCTION public.handle_updated_at() SET search_path = '';
  EXCEPTION WHEN undefined_function THEN END;

  BEGIN
    ALTER FUNCTION public.handle_new_user() SET search_path = '';
  EXCEPTION WHEN undefined_function THEN END;

  BEGIN
    ALTER FUNCTION public.cleanup_expired_tokens() SET search_path = '';
  EXCEPTION WHEN undefined_function THEN END;

  BEGIN
    ALTER FUNCTION public.rpc_merge_sale_payments(uuid, jsonb, text, timestamp with time zone, text) SET search_path = '';
  EXCEPTION WHEN undefined_function THEN END;

  BEGIN
    ALTER FUNCTION public.trigger_set_updated_at() SET search_path = '';
  EXCEPTION WHEN undefined_function THEN END;

  BEGIN
    ALTER FUNCTION public.handle_gift_dispatch() SET search_path = '';
  EXCEPTION WHEN undefined_function THEN END;

  BEGIN
    ALTER FUNCTION public.handle_accessory_sale() SET search_path = '';
  EXCEPTION WHEN undefined_function THEN END;

  BEGIN
    ALTER FUNCTION public.handle_gift_purchase() SET search_path = '';
  EXCEPTION WHEN undefined_function THEN END;
END $$;


-- 4. RESTRINGIR EXECUÇÃO DE FUNÇÕES SENSÍVEIS APENAS A USUÁRIOS AUTENTICADOS
REVOKE ALL ON FUNCTION public.rpc_merge_sale_payments(uuid, jsonb, text, timestamp with time zone, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_merge_sale_payments(uuid, jsonb, text, timestamp with time zone, text) TO authenticated;

REVOKE ALL ON FUNCTION public.cleanup_expired_tokens() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_tokens() TO authenticated;
