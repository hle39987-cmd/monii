// Gọi trực tiếp API Vercel / Netlify từ điện thoại bằng token của bạn. Không qua server nào khác.
const V = 'https://api.vercel.com';
const N = 'https://api.netlify.com/api/v1';

async function req(url, token, opts = {}) {
  const r = await fetch(url, {
    ...opts,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${r.status} ${text.slice(0, 140)}`);
  return text;
}
const json = async (url, token, opts) => {
  const t = await req(url, token, opts);
  return t ? JSON.parse(t) : {};
};

const vState = (s) =>
  s === 'READY' ? 'live' : s === 'ERROR' ? 'failed' : s === 'CANCELED' ? 'canceled' : 'building';
const nState = (s) =>
  s === 'ready' ? 'live' : s === 'error' ? 'failed' : s === 'building' || s === 'enqueued' || s === 'new' ? 'building' : 'canceled';

export async function fetchVercel(token, teamId) {
  const q = teamId ? `&teamId=${teamId}` : '';
  const [projects, deps] = await Promise.all([
    json(`${V}/v9/projects?limit=100${q}`, token),
    json(`${V}/v6/deployments?limit=100${q}`, token),
  ]);
  const projs = (projects.projects || []).map((p) => ({
    id: p.id, name: p.name, provider: 'vercel', paused: !!p.paused,
  }));
  const deployments = (deps.deployments || []).map((d) => ({
    id: d.uid, provider: 'vercel', projectId: d.projectId || projs.find((p) => p.name === d.name)?.id,
    project: d.name, state: vState(d.state || d.readyState), target: d.target || 'preview',
    created: d.created || d.createdAt, url: d.url,
  }));
  return { projects: projs, deployments };
}

export async function fetchNetlify(token) {
  const sites = await json(`${N}/sites?per_page=50`, token);
  const projs = sites.map((s) => ({ id: s.id, name: s.name, provider: 'netlify', paused: !!s.password_protected }));
  const lists = await Promise.all(
    sites.slice(0, 15).map((s) =>
      json(`${N}/sites/${s.id}/deploys?per_page=8`, token)
        .then((ds) => ds.map((d) => ({
          id: d.id, provider: 'netlify', projectId: s.id, project: s.name, state: nState(d.state),
          target: d.context === 'production' ? 'production' : 'preview', created: Date.parse(d.created_at), url: d.deploy_ssl_url,
        })))
        .catch(() => [])
    )
  );
  return { projects: projs, deployments: lists.flat() };
}

export async function killProject(p, tokens) {
  if (p.provider === 'vercel') {
    const q = tokens.vercelTeam ? `?teamId=${tokens.vercelTeam}` : '';
    await req(`${V}/v1/projects/${p.id}/pause${q}`, tokens.vercel, { method: 'POST' });
  } else {
    await req(`${N}/sites/${p.id}`, tokens.netlify, {
      method: 'PUT',
      body: JSON.stringify({ password: `killed-${Date.now()}` }),
    });
  }
}

export async function resumeProject(p, tokens) {
  if (p.provider === 'vercel') {
    const q = tokens.vercelTeam ? `?teamId=${tokens.vercelTeam}` : '';
    await req(`${V}/v1/projects/${p.id}/unpause${q}`, tokens.vercel, { method: 'POST' });
  } else {
    await req(`${N}/sites/${p.id}`, tokens.netlify, { method: 'PUT', body: JSON.stringify({ password: '' }) });
  }
}

export async function rollback(d, tokens) {
  if (d.provider === 'vercel') {
    const q = tokens.vercelTeam ? `?teamId=${tokens.vercelTeam}` : '';
    await req(`${V}/v1/projects/${d.projectId}/rollback/${d.id}${q}`, tokens.vercel, { method: 'POST' });
  } else {
    await req(`${N}/sites/${d.projectId}/deploys/${d.id}/restore`, tokens.netlify, { method: 'POST' });
  }
}
