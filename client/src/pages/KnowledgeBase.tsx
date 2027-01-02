import React, { useCallback, useEffect, useState } from 'react';
import { BookOpen, Edit3, Eye, FolderPlus, Plus, Search, ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react';
import { api, dateTime, titleCase } from '../api';
import { Badge, Confirm, Empty, Field, Modal, useToast } from '../components/ui';

type Article = {
  id: number; tenant_id?: number; category_id: number | null; category_name?: string | null;
  title: string; slug: string; summary: string; body: string; tags: string;
  status: string; views: number; helpful_count: number; not_helpful_count: number;
  updated_at: string; created_at: string;
};
type Category = { id: number; name: string; description: string; sort_order: number; article_count: number };

const emptyForm = { id: 0, title: '', slug: '', summary: '', body: '', tags: '', status: 'published', category_id: '' };

export default function KnowledgeBase() {
  const toast = useToast();
  const [articles, setArticles] = useState<Article[]>([]);
  const [total, setTotal] = useState(0);
  const [categories, setCategories] = useState<Category[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState<typeof emptyForm | null>(null);
  const [catForm, setCatForm] = useState<{ id: number; name: string; description: string; sort_order: string } | null>(null);
  const [view, setView] = useState<Article | null>(null);
  const [remove, setRemove] = useState<Article | null>(null);
  const [removeCat, setRemoveCat] = useState<Category | null>(null);
  const [canWrite, setCanWrite] = useState(true);

  const loadCats = useCallback(async () => {
    try {
      const r = await api<any>('/kb/categories');
      setCategories(r.data || []);
    } catch (e: any) { toast(e.message, 'error'); }
  }, [toast]);

  const loadArticles = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: '100' });
      if (search.trim()) params.set('search', search.trim());
      if (statusFilter) params.set('status', statusFilter);
      if (catFilter) params.set('category_id', catFilter);
      const r = await api<any>(`/kb/articles?${params.toString()}`);
      setArticles(r.data || []);
      setTotal(r.total || 0);
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setLoading(false); }
  }, [search, statusFilter, catFilter, toast]);

  useEffect(() => { loadCats(); }, [loadCats]);
  useEffect(() => { const t = setTimeout(loadArticles, 200); return () => clearTimeout(t); }, [loadArticles]);

  const saveArticle = async () => {
    if (!form) return;
    const body = {
      title: form.title, slug: form.slug || undefined, summary: form.summary, body: form.body,
      tags: form.tags, status: form.status, category_id: form.category_id ? Number(form.category_id) : null,
    };
    try {
      if (form.id) await api(`/kb/articles/${form.id}`, { method: 'PUT', body });
      else await api('/kb/articles', { method: 'POST', body });
      toast(form.id ? 'Article updated' : 'Article created');
      setForm(null); loadArticles(); loadCats();
    } catch (e: any) {
      if (e.status === 403) setCanWrite(false);
      toast(e.message, 'error');
    }
  };

  const saveCategory = async () => {
    if (!catForm) return;
    const body = { name: catForm.name, description: catForm.description, sort_order: Number(catForm.sort_order) || 0 };
    try {
      if (catForm.id) await api(`/kb/categories/${catForm.id}`, { method: 'PUT', body });
      else await api('/kb/categories', { method: 'POST', body });
      toast(catForm.id ? 'Category updated' : 'Category created');
      setCatForm(null); loadCats();
    } catch (e: any) { if (e.status === 403) setCanWrite(false); toast(e.message, 'error'); }
  };

  const deleteArticle = async () => {
    if (!remove) return;
    try {
      await api(`/kb/articles/${remove.id}`, { method: 'DELETE' });
      toast('Article deleted'); setRemove(null); loadArticles(); loadCats();
    } catch (e: any) { if (e.status === 403) setCanWrite(false); toast(e.message, 'error'); }
  };

  const deleteCategory = async () => {
    if (!removeCat) return;
    try {
      await api(`/kb/categories/${removeCat.id}`, { method: 'DELETE' });
      toast('Category deleted'); setRemoveCat(null); loadCats(); loadArticles();
    } catch (e: any) { if (e.status === 403) setCanWrite(false); toast(e.message, 'error'); }
  };

  const openView = async (id: number) => {
    try {
      const r = await api<any>(`/kb/articles/${id}`);
      setView(r.article);
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const feedback = async (helpful: boolean) => {
    if (!view) return;
    try {
      const r = await api<any>(`/kb/articles/${view.id}/feedback`, { method: 'POST', body: { helpful } });
      setView({ ...view, helpful_count: r.helpful_count, not_helpful_count: r.not_helpful_count });
      toast('Thanks for your feedback');
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const editArticle = (a: Article) => setForm({
    id: a.id, title: a.title, slug: a.slug, summary: a.summary, body: a.body,
    tags: a.tags, status: a.status, category_id: a.category_id ? String(a.category_id) : '',
  });

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Knowledge Base</h1>
        <p className="page-desc">SOPs and troubleshooting guides for staff — published articles are also searchable in the customer portal and by the Support AI agent.</p></div>
      <div className="row" style={{ gap: 8 }}>
        {canWrite ? <>
          <button className="btn btn-sm" onClick={() => setCatForm({ id: 0, name: '', description: '', sort_order: String(categories.length + 1) })}>
            <FolderPlus size={14} /> New Category
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => setForm({ ...emptyForm })}><Plus size={14} /> New Article</button>
        </> : <span className="cell-sub">Read-only access</span>}
      </div>
    </div>

    <div className="card" style={{ marginBottom: 16 }}>
      <div className="card-body" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: 1, minWidth: 220 }}>
          <Search size={15} style={{ position: 'absolute', left: 11, top: 11, color: 'var(--text-muted)' }} />
          <input style={{ paddingLeft: 34 }} placeholder="Search articles by title, body or tag…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <select style={{ width: 160 }} value={catFilter} onChange={(e) => setCatFilter(e.target.value)}>
          <option value="">All categories</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.article_count})</option>)}
        </select>
        <select style={{ width: 140 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">All statuses</option>
          <option value="published">Published</option>
          <option value="draft">Draft</option>
        </select>
        <span className="cell-sub">{total} article{total === 1 ? '' : 's'}</span>
      </div>
    </div>

    <div className="card" style={{ marginBottom: 18 }}>
      <div className="table-wrap"><table>
        <thead><tr><th>Article</th><th>Category</th><th>Status</th><th className="text-right">Views</th><th className="text-right">Helpful</th><th>Updated</th><th /></tr></thead>
        <tbody>
          {articles.map((a) => <tr key={a.id}>
            <td style={{ maxWidth: 420 }}>
              <div className="cell-strong">{a.title}</div>
              <div className="cell-sub" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.summary || a.slug}</div>
            </td>
            <td>{a.category_name || <span className="cell-sub">—</span>}</td>
            <td><Badge value={a.status} /></td>
            <td className="text-right tabular">{a.views}</td>
            <td className="text-right tabular">{a.helpful_count} / {a.not_helpful_count}</td>
            <td className="cell-sub">{dateTime(a.updated_at)}</td>
            <td><div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
              <button className="icon-btn" title="View article" onClick={() => openView(a.id)}><Eye size={15} /></button>
              {canWrite && <><button className="icon-btn" title="Edit article" onClick={() => editArticle(a)}><Edit3 size={15} /></button>
              <button className="icon-btn" title="Delete article" onClick={() => setRemove(a)}><Trash2 size={15} /></button></>}
            </div></td>
          </tr>)}
          {!loading && articles.length === 0 && <tr><td colSpan={7}><Empty text="No knowledge base articles match your filters" /></td></tr>}
        </tbody>
      </table></div>
    </div>

    <div className="card">
      <div className="card-header"><div><div className="card-title"><BookOpen size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Categories</div>
        <div className="card-subtitle">Deleting a category keeps its articles and clears their category assignment.</div></div></div>
      <div className="table-wrap"><table>
        <thead><tr><th>Name</th><th>Description</th><th className="text-right">Published Articles</th><th className="text-right">Order</th><th /></tr></thead>
        <tbody>
          {categories.map((c) => <tr key={c.id}>
            <td className="cell-strong">{c.name}</td>
            <td className="cell-sub">{c.description || '—'}</td>
            <td className="text-right tabular">{c.article_count}</td>
            <td className="text-right tabular">{c.sort_order}</td>
            <td><div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
              {canWrite && <><button className="icon-btn" title="Edit category" onClick={() => setCatForm({ id: c.id, name: c.name, description: c.description, sort_order: String(c.sort_order) })}><Edit3 size={15} /></button>
              <button className="icon-btn" title="Delete category" onClick={() => setRemoveCat(c)}><Trash2 size={15} /></button></>}
            </div></td>
          </tr>)}
          {!categories.length && <tr><td colSpan={5}><Empty text="No categories yet" /></td></tr>}
        </tbody>
      </table></div>
    </div>

    {form && <Modal title={form.id ? 'Edit Knowledge Base Article' : 'New Knowledge Base Article'} onClose={() => setForm(null)} large footer={
      <><button className="btn" onClick={() => setForm(null)}>Cancel</button>
        <button className="btn btn-primary" disabled={!form.title.trim() || !form.body.trim()} onClick={saveArticle}>
          {form.id ? 'Save Changes' : 'Create Article'}</button></>
    }>
      <Field label="Title *"><input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} autoFocus /></Field>
      <div className="grid grid-2">
        <Field label="Category"><select value={form.category_id} onChange={(e) => setForm({ ...form, category_id: e.target.value })}>
          <option value="">Uncategorized</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select></Field>
        <Field label="Status"><select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
          <option value="published">Published</option><option value="draft">Draft</option>
        </select></Field>
      </div>
      <Field label="Slug" hint="Leave blank to generate from the title; must be unique within your organization.">
        <input value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} placeholder="auto-generated" /></Field>
      <Field label="Summary"><input value={form.summary} onChange={(e) => setForm({ ...form, summary: e.target.value })} placeholder="One-line description shown in search results" /></Field>
      <Field label="Tags" hint="Comma-separated keywords used by search and the Support AI agent.">
        <input value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} placeholder="fiber, ont, troubleshooting" /></Field>
      <Field label="Body *"><textarea rows={10} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></Field>
    </Modal>}

    {catForm && <Modal title={catForm.id ? 'Edit Category' : 'New Category'} onClose={() => setCatForm(null)} footer={
      <><button className="btn" onClick={() => setCatForm(null)}>Cancel</button>
        <button className="btn btn-primary" disabled={!catForm.name.trim()} onClick={saveCategory}>
          {catForm.id ? 'Save Changes' : 'Create Category'}</button></>
    }>
      <Field label="Name *"><input value={catForm.name} onChange={(e) => setCatForm({ ...catForm, name: e.target.value })} autoFocus /></Field>
      <Field label="Description"><input value={catForm.description} onChange={(e) => setCatForm({ ...catForm, description: e.target.value })} /></Field>
      <Field label="Sort Order"><input type="number" value={catForm.sort_order} onChange={(e) => setCatForm({ ...catForm, sort_order: e.target.value })} /></Field>
    </Modal>}

    {view && <Modal title={view.title} onClose={() => setView(null)} large footer={
      <><span className="cell-sub" style={{ marginRight: 'auto' }}>{view.views} views · Updated {dateTime(view.updated_at)}</span>
        <button className="btn btn-sm" onClick={() => feedback(true)}><ThumbsUp size={13} /> Helpful ({view.helpful_count})</button>
        <button className="btn btn-sm" onClick={() => feedback(false)}><ThumbsDown size={13} /> Not helpful ({view.not_helpful_count})</button>
        <button className="btn btn-primary" onClick={() => setView(null)}>Close</button></>
    }>
      <div className="row" style={{ gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <Badge value={view.status} />
        {view.category_name && <span className="badge" style={{ textTransform: 'none' }}>{view.category_name}</span>}
        {(view.tags || '').split(',').filter(Boolean).map((t) => <span key={t} className="badge" style={{ textTransform: 'none' }}>#{t.trim()}</span>)}
      </div>
      {view.summary && <p className="cell-sub" style={{ fontSize: 13.5, marginTop: 0 }}>{view.summary}</p>}
      <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13.5, lineHeight: 1.6, margin: 0 }}>{view.body}</pre>
    </Modal>}

    {remove && <Confirm title="Delete Article" message={`Delete “${remove.title}”? This also removes it from the portal and AI search.`}
      onConfirm={deleteArticle} onClose={() => setRemove(null)} />}
    {removeCat && <Confirm title="Delete Category" message={`Delete category “${removeCat.name}”? Its articles will remain under Uncategorized.`}
      onConfirm={deleteCategory} onClose={() => setRemoveCat(null)} />}
  </>;
}
