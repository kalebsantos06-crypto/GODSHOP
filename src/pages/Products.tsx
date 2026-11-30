import React, { useState, useMemo, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { db } from '../services/db';
import { formatBRL } from '../lib/formatCurrency';
import { Plus, Trash2, Edit2, Search } from 'lucide-react';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import ConfirmationModal from '../components/ui/ConfirmationModal';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { buildSearchIndex, filterIndexedItems } from '../lib/searchIndex';

export default function Inventory() {
  const queryClient = useQueryClient();
  const [isAdding, setIsAdding] = useState(false);
  const [editingProduct, setEditingProduct] = useState<any>(null);
  const [formCategory, setFormCategory] = useState<string>('Outro');
  const [deleteId, setDeleteId] = useState<string | null>(null);
  
  const { data: products = [], isLoading } = useQuery({
    queryKey: ['products'],
    queryFn: () => db.products.list(),
  });

  const { data: suppliers = [] } = useQuery({
    queryKey: ['suppliers'],
    queryFn: () => db.suppliers.list(),
  });

  const addMutation = useMutation({
    mutationFn: (newProduct: any) => db.products.create(newProduct),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['products'] });
      setIsAdding(false);
      toast.success('Produto adicionado ao estoque!');
    },
    onError: () => toast.error('Erro ao adicionar produto.')
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string, data: any }) => db.products.update(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['products'] });
      setEditingProduct(null);
      toast.success('Produto atualizado!');
    },
    onError: () => toast.error('Erro ao atualizar produto.')
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => db.products.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['products'] });
      toast.success('Produto removido!');
    }
  });

  const handleAdd = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    const category = formData.get('category') as string;
    const details = (category === 'iPhone' || category === 'Smartphone' || category === 'Games')
      ? { storage: formData.get('storage'), ram: formData.get('ram') }
      : undefined;
    const rawQty = Number(formData.get('stock_quantity'));
    const stockQuantity = Number.isFinite(rawQty) ? Math.max(0, Math.round(rawQty)) : 0;
    const rawSupplierId = String(formData.get('supplier_id') || '').trim();
    const nowIso = new Date().toISOString();

    const data = {
      name: String(formData.get('name') || '').trim(),
      category: category,
      description: String(formData.get('description') || ''),
      buy_price: Number(formData.get('buy_price')) || 0,
      sell_price: Number(formData.get('sell_price')) || 0,
      stock_quantity: stockQuantity,
      status: (stockQuantity <= 0 ? 'vendido' : 'disponivel') as 'disponivel' | 'vendido',
      supplier_id: rawSupplierId || null,
      details,
      updated_at: nowIso,
    };

    if (editingProduct?.id) {
      updateMutation.mutate({ id: editingProduct.id, data });
    } else {
      addMutation.mutate({
        ...data,
        created_at: nowIso,
      });
    }
  };

  const [statusFilter, setStatusFilter] = useState<'all' | 'disponivel' | 'vendido'>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDebouncedValue(searchTerm, 250);
  const [visibleLimit, setVisibleLimit] = useState(50);

  const { availableCount, soldCount } = useMemo(() => {
    let available = 0;
    let sold = 0;
    for (const p of products) {
      const isSold = p.status === 'vendido' || (p.stock_quantity ?? 1) === 0;
      if (isSold) sold++;
      else available++;
    }
    return { availableCount: available, soldCount: sold };
  }, [products]);

  const indexedProducts = useMemo(
    () =>
      buildSearchIndex(products, (p) => [
        p.name,
        p.category,
        p.description,
        p.details?.storage,
        p.details?.ram,
      ]),
    [products]
  );

  const filteredProducts = useMemo(() => {
    const searchMatched = debouncedSearchTerm.trim()
      ? filterIndexedItems(indexedProducts, debouncedSearchTerm)
      : products;
    return searchMatched.filter(product => {
      const isSold = product.status === 'vendido' || (product.stock_quantity ?? 1) === 0;
      if (statusFilter === 'disponivel') return !isSold;
      if (statusFilter === 'vendido') return isSold;
      return true;
    });
  }, [indexedProducts, products, debouncedSearchTerm, statusFilter]);

  useEffect(() => {
    setVisibleLimit(50);
  }, [statusFilter, debouncedSearchTerm]);

  const visibleProducts = useMemo(
    () => filteredProducts.slice(0, visibleLimit),
    [filteredProducts, visibleLimit]
  );

  if (isLoading) return <div>Carregando...</div>;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Estoque de Produtos</h1>
          <p className="text-muted-foreground text-sm mt-1">Gerencie seu estoque e produtos cadastrados</p>
          <div className="flex flex-wrap items-center gap-2 mt-3">
            <button
              onClick={() => setStatusFilter('all')}
              className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors ${statusFilter === 'all' ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-muted/80'}`}
            >
              Todos ({products.length})
            </button>
            <button
              onClick={() => setStatusFilter('disponivel')}
              className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors ${statusFilter === 'disponivel' ? 'bg-emerald-600 text-white' : 'bg-muted text-muted-foreground hover:bg-muted/80'}`}
            >
              Disponíveis ({availableCount})
            </button>
            <button
              onClick={() => setStatusFilter('vendido')}
              className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors ${statusFilter === 'vendido' ? 'bg-amber-600 text-white' : 'bg-muted text-muted-foreground hover:bg-muted/80'}`}
            >
              Vendidos ({soldCount})
            </button>
            <div className="relative ml-auto sm:ml-2">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar produto..."
                className="pl-8 pr-3 py-1 border rounded-md text-xs bg-background w-44 sm:w-56"
              />
            </div>
          </div>
        </div>
        <button 
          onClick={() => {
            setIsAdding(!isAdding);
            setEditingProduct(null);
            setFormCategory('Outro');
          }}
          className="bg-primary text-primary-foreground px-4 py-2 rounded-md flex items-center gap-2 text-sm font-medium hover:bg-primary/90"
        >
          <Plus className="h-4 w-4" />
          {isAdding ? 'Fechar' : 'Adicionar Produto'}
        </button>
      </div>

      {(isAdding || editingProduct) && (
        <div className="bg-card border rounded-xl p-6 shadow-sm">
          <h2 className="text-lg font-semibold mb-4">{editingProduct ? 'Editar Produto' : 'Novo Produto'}</h2>
          <form key={editingProduct?.id || 'new-product'} onSubmit={handleAdd} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="space-y-2">
              <label className="text-sm font-medium">Nome</label>
              <input name="name" defaultValue={editingProduct?.name} required className="w-full p-2 border rounded-md" placeholder="Ex: Produto X" />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">Categoria</label>
              <select 
                name="category" 
                value={formCategory}
                required 
                className="w-full p-2 border rounded-md bg-background"
                onChange={(e) => {
                  const val = e.target.value;
                  setFormCategory(val);
                  if (editingProduct) {
                    setEditingProduct({ ...editingProduct, category: val });
                  }
                }}
              >
                <option value="iPhone">iPhone</option>
                <option value="Smartphone">Smartphone</option>
                <option value="Games">Games</option>
                <option value="Outro">Outro</option>
              </select>
            </div>
            {(formCategory === 'iPhone' || formCategory === 'Smartphone' || formCategory === 'Games') && (
              <>
                <div className="space-y-2">
                  <label className="text-sm font-medium">Armazenamento</label>
                  <input name="storage" defaultValue={editingProduct?.details?.storage} className="w-full p-2 border rounded-md" placeholder="Ex: 128GB" />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium">Memória RAM</label>
                  <input name="ram" defaultValue={editingProduct?.details?.ram} className="w-full p-2 border rounded-md" placeholder="Ex: 8GB" />
                </div>
              </>
            )}
            <div className="space-y-2">
              <label className="text-sm font-medium">Quantidade</label>
              <input name="stock_quantity" defaultValue={editingProduct ? (editingProduct.stock_quantity ?? 0) : 1} min={0} type="number" required className="w-full p-2 border rounded-md" />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">Preço de Compra</label>
              <input name="buy_price" defaultValue={editingProduct?.buy_price} type="number" step="0.01" required className="w-full p-2 border rounded-md" placeholder="R$ 0,00" />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">Preço de Venda</label>
              <input name="sell_price" defaultValue={editingProduct?.sell_price} type="number" step="0.01" className="w-full p-2 border rounded-md" placeholder="R$ 0,00" />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">Fornecedor</label>
              <select name="supplier_id" defaultValue={editingProduct?.supplier_id} className="w-full p-2 border rounded-md bg-background">
                <option value="">Selecione...</option>
                {suppliers.map(s => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
            <div className="space-y-2 md:col-span-2 lg:col-span-3">
              <label className="text-sm font-medium">Descrição</label>
              <textarea name="description" defaultValue={editingProduct?.description} className="w-full p-2 border rounded-md" />
            </div>
            <div className="flex items-end gap-2">
              <button
                type="submit"
                disabled={addMutation.isPending || updateMutation.isPending}
                className="bg-primary text-primary-foreground px-4 py-2 rounded-md font-medium flex-1 disabled:opacity-50"
              >
                {addMutation.isPending || updateMutation.isPending ? 'Salvando...' : (editingProduct ? 'Atualizar' : 'Salvar')}
              </button>
              <button type="button" onClick={() => { setIsAdding(false); setEditingProduct(null); }} className="bg-muted text-muted-foreground px-4 py-2 rounded-md font-medium">
                Cancelar
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="bg-card border rounded-xl overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-muted/50 text-muted-foreground">
              <tr>
                <th className="px-4 py-3 font-medium">Nome</th>
                <th className="px-4 py-3 font-medium">Categoria</th>
                <th className="px-4 py-3 font-medium">Qtd</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Preço (Compra)</th>
                <th className="px-4 py-3 font-medium">Preço (Venda)</th>
                <th className="px-4 py-3 font-medium text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {visibleProducts.map((product) => {
                const isSold = product.status === 'vendido' || (product.stock_quantity ?? 1) === 0;
                return (
                  <tr key={product.id} className="hover:bg-muted/50">
                    <td className="px-4 py-3 font-medium">{product.name}</td>
                    <td className="px-4 py-3">{product.category}</td>
                    <td className="px-4 py-3">{product.stock_quantity}</td>
                    <td className="px-4 py-3">
                      {isSold ? (
                        <span className="text-[10px] font-bold bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full">
                          Vendido
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full">
                          Disponível
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">{formatBRL(product.buy_price)}</td>
                    <td className="px-4 py-3">{product.sell_price ? formatBRL(product.sell_price) : '-'}</td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <button 
                          onClick={() => {
                            setEditingProduct(product);
                            setFormCategory(product.category || 'Outro');
                            setIsAdding(false);
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                          }}
                          className="text-muted-foreground hover:text-foreground p-2 rounded-md transition-colors"
                        >
                          <Edit2 className="h-4 w-4" />
                        </button>
                        <button 
                          onClick={() => setDeleteId(product.id)}
                          className="text-destructive hover:bg-destructive/10 p-2 rounded-md transition-colors"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filteredProducts.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">
                    Nenhum produto encontrado com este filtro.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {filteredProducts.length > visibleProducts.length && (
          <div className="p-4 border-t flex items-center justify-center">
            <button
              type="button"
              onClick={() => setVisibleLimit((prev) => prev + 50)}
              className="px-4 py-2 rounded-lg border bg-background hover:bg-muted text-xs font-semibold transition cursor-pointer"
            >
              Carregar mais ({filteredProducts.length - visibleProducts.length} restantes)
            </button>
          </div>
        )}
      </div>

      <ConfirmationModal
        isOpen={!!deleteId}
        onClose={() => setDeleteId(null)}
        onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
        title="Excluir Produto"
        message="Tem certeza que deseja remover este produto? Esta ação não pode ser desfeita."
        confirmText="Excluir"
      />
    </div>
  );
}
