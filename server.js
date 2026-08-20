const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const sqlite3 = require("sqlite3").verbose();
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const db = new sqlite3.Database(path.join(__dirname, "projects.db"));
const SECRET = process.env.JWT_SECRET || "change-this-secret-before-production";
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));
db.serialize(() => {
  db.run(
    "CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL)",
  );
  db.run(
    "CREATE TABLE IF NOT EXISTS projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT DEFAULT '', owner_id INTEGER NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP)",
  );
  db.run(
    "CREATE TABLE IF NOT EXISTS project_members (project_id INTEGER NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY(project_id,user_id))",
  );
  db.run(
    "CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, title TEXT NOT NULL, description TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'todo', assignee_id INTEGER, created_by INTEGER NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP)",
  );
  db.run(
    "CREATE TABLE IF NOT EXISTS comments (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL, user_id INTEGER NOT NULL, content TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP)",
  );
  db.run(
    "CREATE TABLE IF NOT EXISTS notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, message TEXT NOT NULL, read INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP)",
  );
});
function auth(req, res, next) {
  const token = (req.headers.authorization || "").replace("Bearer ", "");
  try {
    req.user = jwt.verify(token, SECRET);
    next();
  } catch {
    res.status(401).json({ message: "Please sign in to continue." });
  }
}
function token(user) {
  return jwt.sign({ id: user.id, name: user.name }, SECRET, {
    expiresIn: "7d",
  });
}
function member(projectId, userId, cb) {
  db.get(
    "SELECT 1 FROM project_members WHERE project_id=? AND user_id=?",
    [projectId, userId],
    (e, row) => cb(Boolean(row)),
  );
}
function alert(userId, message) {
  db.run("INSERT INTO notifications (user_id,message) VALUES (?,?)", [
    userId,
    message,
  ]);
  io.to(`user-${userId}`).emit("notification", message);
}
io.on("connection", (socket) =>
  socket.on("authenticate", (value) => {
    try {
      socket.join(`user-${jwt.verify(value, SECRET).id}`);
    } catch {}
  }),
);
app.post("/api/register", async (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password)
    return res.status(400).json({ message: "All fields are required." });
  const hash = await bcrypt.hash(password, 10);
  db.run(
    "INSERT INTO users(name,email,password) VALUES (?,?,?)",
    [name.trim(), email.toLowerCase(), hash],
    function (err) {
      if (err)
        return res.status(400).json({ message: "Email already registered." });
      const user = { id: this.lastID, name: name.trim() };
      res.status(201).json({ token: token(user), user });
    },
  );
});
app.post("/api/login", (req, res) =>
  db.get(
    "SELECT * FROM users WHERE email=?",
    [String(req.body.email || "").toLowerCase()],
    async (e, user) => {
      if (
        !user ||
        !(await bcrypt.compare(req.body.password || "", user.password))
      )
        return res
          .status(401)
          .json({ message: "Incorrect email or password." });
      res.json({ token: token(user), user: { id: user.id, name: user.name } });
    },
  ),
);
app.get("/api/projects", auth, (req, res) =>
  db.all(
    `SELECT p.*,u.name owner FROM projects p JOIN project_members m ON m.project_id=p.id JOIN users u ON u.id=p.owner_id WHERE m.user_id=? ORDER BY p.created_at DESC`,
    [req.user.id],
    (e, rows) => res.json(rows || []),
  ),
);
app.post("/api/projects", auth, (req, res) => {
  const { name, description = "" } = req.body;
  if (!name?.trim())
    return res.status(400).json({ message: "Project name is required." });
  db.run(
    "INSERT INTO projects(name,description,owner_id) VALUES (?,?,?)",
    [name.trim(), description.trim(), req.user.id],
    function (e) {
      if (e)
        return res.status(500).json({ message: "Could not create project." });
      db.run("INSERT INTO project_members(project_id,user_id) VALUES (?,?)", [
        this.lastID,
        req.user.id,
      ]);
      res.status(201).json({
        id: this.lastID,
        name: name.trim(),
        description,
        owner: req.user.name,
      });
    },
  );
});
app.get("/api/projects/:id", auth, (req, res) =>
  member(req.params.id, req.user.id, (allowed) => {
    if (!allowed)
      return res.status(403).json({ message: "Project access denied." });
    db.get("SELECT * FROM projects WHERE id=?", [req.params.id], (e, project) =>
      db.all(
        `SELECT u.id,u.name,u.email FROM users u JOIN project_members m ON m.user_id=u.id WHERE m.project_id=?`,
        [req.params.id],
        (x, members) =>
          db.all(
            `SELECT t.*,u.name assignee_name FROM tasks t LEFT JOIN users u ON u.id=t.assignee_id WHERE t.project_id=? ORDER BY t.created_at DESC`,
            [req.params.id],
            (y, tasks) => res.json({ project, members, tasks: tasks || [] }),
          ),
      ),
    );
  }),
);
app.post("/api/projects/:id/members", auth, (req, res) =>
  member(req.params.id, req.user.id, (allowed) => {
    if (!allowed)
      return res.status(403).json({ message: "Project access denied." });
    db.get(
      "SELECT id,name FROM users WHERE email=?",
      [String(req.body.email || "").toLowerCase()],
      (e, user) => {
        if (!user)
          return res
            .status(404)
            .json({ message: "No user exists with that email." });
        db.run(
          "INSERT OR IGNORE INTO project_members(project_id,user_id) VALUES (?,?)",
          [req.params.id, user.id],
          () => {
            alert(user.id, `You were added to a project by ${req.user.name}.`);
            io.emit("project-update", req.params.id);
            res.json(user);
          },
        );
      },
    );
  }),
);
app.post("/api/projects/:id/tasks", auth, (req, res) =>
  member(req.params.id, req.user.id, (allowed) => {
    if (!allowed)
      return res.status(403).json({ message: "Project access denied." });
    const {
      title,
      description = "",
      assigneeId = null,
      status = "todo",
    } = req.body;
    if (!title?.trim())
      return res.status(400).json({ message: "Task title is required." });
    db.run(
      "INSERT INTO tasks(project_id,title,description,status,assignee_id,created_by) VALUES (?,?,?,?,?,?)",
      [
        req.params.id,
        title.trim(),
        description.trim(),
        status,
        assigneeId || null,
        req.user.id,
      ],
      function (e) {
        if (e)
          return res.status(500).json({ message: "Could not create task." });
        if (assigneeId)
          alert(assigneeId, `${req.user.name} assigned you a task: ${title}`);
        io.emit("project-update", req.params.id);
        res.status(201).json({ id: this.lastID });
      },
    );
  }),
);
app.put("/api/tasks/:id", auth, (req, res) =>
  db.get("SELECT * FROM tasks WHERE id=?", [req.params.id], (e, task) => {
    if (!task) return res.status(404).json({ message: "Task not found." });
    member(task.project_id, req.user.id, (allowed) => {
      if (!allowed)
        return res.status(403).json({ message: "Project access denied." });
      const {
        title = task.title,
        description = task.description,
        status = task.status,
        assigneeId = task.assignee_id,
      } = req.body;
      db.run(
        "UPDATE tasks SET title=?,description=?,status=?,assignee_id=? WHERE id=?",
        [title, description, status, assigneeId || null, task.id],
        () => {
          if (assigneeId && assigneeId !== task.assignee_id)
            alert(assigneeId, `${req.user.name} assigned you a task: ${title}`);
          io.emit("project-update", task.project_id);
          res.json({ ok: true });
        },
      );
    });
  }),
);
app.get("/api/tasks/:id/comments", auth, (req, res) =>
  db.all(
    "SELECT c.*,u.name FROM comments c JOIN users u ON u.id=c.user_id WHERE c.task_id=? ORDER BY c.created_at",
    [req.params.id],
    (e, rows) => res.json(rows || []),
  ),
);
app.post("/api/tasks/:id/comments", auth, (req, res) => {
  const content = String(req.body.content || "").trim();
  if (!content)
    return res.status(400).json({ message: "Write a comment first." });
  db.get("SELECT * FROM tasks WHERE id=?", [req.params.id], (e, task) => {
    if (!task) return res.status(404).json({ message: "Task not found." });
    member(task.project_id, req.user.id, (allowed) => {
      if (!allowed)
        return res.status(403).json({ message: "Project access denied." });
      db.run(
        "INSERT INTO comments(task_id,user_id,content) VALUES (?,?,?)",
        [task.id, req.user.id, content],
        function () {
          if (task.assignee_id && task.assignee_id !== req.user.id)
            alert(
              task.assignee_id,
              `${req.user.name} commented on: ${task.title}`,
            );
          io.emit("project-update", task.project_id);
          res.status(201).json({ id: this.lastID });
        },
      );
    });
  });
});
app.get("/api/notifications", auth, (req, res) =>
  db.all(
    "SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 20",
    [req.user.id],
    (e, rows) => res.json(rows || []),
  ),
);
server.listen(process.env.PORT || 3002, () =>
  console.log("Project app running at http://localhost:3002"),
);
