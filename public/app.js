const state = {
  token: localStorage.getItem("orbitToken"),
  user: JSON.parse(localStorage.getItem("orbitUser") || "null"),
  projects: [],
  project: null,
  task: null,
};
const $ = (s) => document.querySelector(s);
const socket = io();
function api(url, options = {}) {
  return fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${state.token}`,
      ...options.headers,
    },
  });
}
function toast(m) {
  $("#toast").textContent = m;
  $("#toast").classList.add("show");
  setTimeout(() => $("#toast").classList.remove("show"), 2600);
}
function initials(n) {
  return n
    .split(" ")
    .map((x) => x[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}
function save(d) {
  state.token = d.token;
  state.user = d.user;
  localStorage.setItem("orbitToken", d.token);
  localStorage.setItem("orbitUser", JSON.stringify(d.user));
  socket.emit("authenticate", d.token);
}
function closeAll() {
  document.querySelectorAll("dialog").forEach((d) => d.close());
}
function auth(register) {
  $("#authHeading").textContent = register ? "Create account" : "Sign in";
  $("#name").style.display = register ? "block" : "none";
  $("#name").required = register;
  $("#authForm").dataset.register = register;
  $("#authModal").showModal();
}
document.querySelectorAll(".close").forEach((x) => (x.onclick = closeAll));
$("#authForm").onsubmit = async (e) => {
  e.preventDefault();
  const register = e.target.dataset.register === "true";
  const body = register
    ? {
        name: $("#name").value,
        email: $("#email").value,
        password: $("#password").value,
      }
    : { email: $("#email").value, password: $("#password").value };
  const r = await fetch(register ? "/api/register" : "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const d = await r.json();
  if (!r.ok) return toast(d.message);
  save(d);
  closeAll();
  start();
};
async function start() {
  if (!state.user) return;
  $("#welcome").hidden = true;
  $("#app").hidden = false;
  $("#user").innerHTML =
    `<div class="person"><span class="avatar">${initials(state.user.name)}</span><div><strong>${state.user.name}</strong><p>My workspace</p></div></div>`;
  socket.emit("authenticate", state.token);
  const r = await api("/api/projects");
  state.projects = await r.json();
  $("#projectList").innerHTML =
    state.projects
      .map(
        (p) =>
          `<button class="project ${state.project?.project?.id === p.id ? "active" : ""}" onclick="loadProject(${p.id})">${p.name}</button>`,
      )
      .join("") || "<small>No projects yet</small>";
  if (state.project) loadProject(state.project.project.id);
}
window.newProject = () => $("#projectModal").showModal();
$("#projectForm").onsubmit = async (e) => {
  e.preventDefault();
  const r = await api("/api/projects", {
    method: "POST",
    body: JSON.stringify({
      name: $("#projectName").value,
      description: $("#projectDescription").value,
    }),
  });
  const d = await r.json();
  if (!r.ok) return toast(d.message);
  closeAll();
  $("#projectForm").reset();
  await start();
  loadProject(d.id);
};
window.loadProject = async (id) => {
  const r = await api(`/api/projects/${id}`);
  const d = await r.json();
  if (!r.ok) return toast(d.message);
  state.project = d;
  renderBoard();
  $("#projectList")
    .querySelectorAll(".project")
    .forEach((b) =>
      b.classList.toggle("active", b.textContent === d.project.name),
    );
};
function card(t) {
  return `<article class="card" onclick="editTask(${t.id})"><strong>${t.title}</strong><p>${t.description || "No description"}</p><small>${t.assignee_name ? `Assigned to ${t.assignee_name}` : "Unassigned"}</small><br><button class="chip" onclick="event.stopPropagation();openComments(${t.id})">Comments</button></article>`;
}
function renderBoard() {
  const d = state.project;
  const sets = {
    todo: ["To do", []],
    doing: ["In progress", []],
    done: ["Done", []],
  };
  d.tasks.forEach((t) => sets[t.status][1].push(t));
  $("#board").innerHTML =
    `<div class="board-head"><div><h1>${d.project.name}</h1><p>${d.project.description || "No description"}</p><div class="members">${d.members.map((m) => `<span class="chip">${m.name}</span>`).join("")}<button class="chip" onclick="addMember()">+ Add member</button></div></div><button class="primary" onclick="newTask()">+ Add task</button></div><div class="columns">${Object.entries(
      sets,
    )
      .map(
        ([key, [name, tasks]]) =>
          `<section class="column"><h3>${name} · ${tasks.length}</h3>${tasks.map(card).join("")}</section>`,
      )
      .join("")}</div>`;
}
window.addMember = async () => {
  const email = prompt("Enter the teammate’s registered email:");
  if (!email) return;
  const r = await api(`/api/projects/${state.project.project.id}/members`, {
    method: "POST",
    body: JSON.stringify({ email }),
  });
  const d = await r.json();
  if (!r.ok) return toast(d.message);
  toast(`${d.name} added to project.`);
  loadProject(state.project.project.id);
};
window.newTask = () => {
  state.task = null;
  $("#taskHeading").textContent = "New task";
  $("#taskForm").reset();
  fillMembers();
  $("#taskModal").showModal();
};
function fillMembers() {
  const s = $("#taskAssignee");
  s.innerHTML =
    '<option value="">Unassigned</option>' +
    state.project.members
      .map((m) => `<option value="${m.id}">${m.name}</option>`)
      .join("");
}
window.editTask = async (id) => {
  state.task = state.project.tasks.find((t) => t.id === id);
  $("#taskHeading").textContent = "Edit task";
  $("#taskTitle").value = state.task.title;
  $("#taskDescription").value = state.task.description;
  fillMembers();
  $("#taskAssignee").value = state.task.assignee_id || "";
  $("#taskStatus").value = state.task.status;
  $("#taskModal").showModal();
};
$("#taskForm").onsubmit = async (e) => {
  e.preventDefault();
  const data = {
    title: $("#taskTitle").value,
    description: $("#taskDescription").value,
    assigneeId: $("#taskAssignee").value || null,
    status: $("#taskStatus").value,
  };
  const url = state.task
    ? `/api/tasks/${state.task.id}`
    : `/api/projects/${state.project.project.id}/tasks`;
  const r = await api(url, {
    method: state.task ? "PUT" : "POST",
    body: JSON.stringify(data),
  });
  const d = await r.json();
  if (!r.ok) return toast(d.message);
  closeAll();
  loadProject(state.project.project.id);
};
window.openComments = async (id) => {
  state.task = state.project.tasks.find((t) => t.id === id);
  $("#commentTitle").textContent = state.task.title;
  const r = await api(`/api/tasks/${id}/comments`);
  const comments = await r.json();
  $("#comments").innerHTML =
    comments
      .map(
        (c) =>
          `<div class="comment"><strong>${c.name}</strong><p>${c.content}</p></div>`,
      )
      .join("") || "<p>No comments yet.</p>";
  $("#commentModal").showModal();
};
$("#commentForm").onsubmit = async (e) => {
  e.preventDefault();
  const r = await api(`/api/tasks/${state.task.id}/comments`, {
    method: "POST",
    body: JSON.stringify({ content: $("#commentText").value }),
  });
  if (!r.ok) return toast("Could not add comment.");
  $("#commentText").value = "";
  openComments(state.task.id);
};
socket.on("project-update", (id) => {
  if (state.project?.project.id === Number(id)) loadProject(id);
});
socket.on("notification", (m) => toast(m));
if (state.user) start();
