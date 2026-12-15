const express = require("express");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const { MongoClient, ObjectId } = require("mongodb");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 5000;
const JWT_SECRET =
  process.env.ACCESS_TOKEN_SECRET ||
  process.env.JWT_SECRET ||
  "ideavault_fallback_secret_key";


const corsOptions = {
  origin: true,
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
};

app.use(cors(corsOptions));
app.options(/.*/, cors(corsOptions));
app.use(express.json());

const uri = process.env.MONGODB_URI;
const client = uri ? new MongoClient(uri) : null;

let ideasCollection = null;
let commentsCollection = null;
let bookmarksCollection = null;
let dbReady = false;
let dbConnectionPromise = null;

async function connectDB() {
  if (dbReady && ideasCollection && commentsCollection && bookmarksCollection) {
    return;
  }
  if (!client) {
    console.warn("MONGODB_URI missing in backend/.env");
    return;
  }
  if (!dbConnectionPromise) {
    dbConnectionPromise = (async () => {
      try {
        await client.connect();
        const db = client.db(process.env.DB_NAME || "ideavault");
        ideasCollection = db.collection("ideas");
        commentsCollection = db.collection("comments");
        bookmarksCollection = db.collection("bookmarks");
        dbReady = true;
        console.log("Connected to MongoDB");
      } catch (err) {
        dbConnectionPromise = null;
        console.error("MongoDB connection failed:", err.message);
      }
    })();
  }
  await dbConnectionPromise;
}

app.use(async (_req, _res, next) => {
  if (!dbReady) {
    await connectDB();
  }
  next();
});

function toObjectId(id) {
  if (!ObjectId.isValid(id)) return null;
  return new ObjectId(id);
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function verifyToken(req, res, next) {
  const authHeader = req.headers.authorization || "";
  if (!authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ message: "Unauthorized: Missing token" });
  }

  const token = authHeader.split(" ")[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.decoded = decoded;
    next();
  } catch (_err) {
    return res
      .status(401)
      .json({ message: "Unauthorized: Invalid or expired token" });
  }
}

app.get("/", (_req, res) => {
  res.json({
    service: "IdeaVault API",
    status: "running",
    dbReady,
    timestamp: new Date().toISOString(),
  });
});

app.post("/api/jwt", (req, res) => {
  const email = normalizeText(req.body?.email);
  const name = normalizeText(req.body?.name) || "Member";

  if (!email) {
    return res
      .status(400)
      .json({ message: "Email is required to generate token" });
  }

  const token = jwt.sign({ email, name }, JWT_SECRET, {
    expiresIn: "7d",
  });

  res.json({ token });
});

app.get("/api/ideas/trending", async (_req, res) => {
  if (!dbReady || !ideasCollection) return res.json([]);
  try {
    const pipeline = [
      {
        $addFields: {
          trendingScore: {
            $add: [
              { $multiply: [{ $ifNull: ["$upvotes", 0] }, 3] },
              { $multiply: [{ $ifNull: ["$commentsCount", 0] }, 2] },
            ],
          },
        },
      },
      { $sort: { trendingScore: -1, createdAt: -1 } },
      { $limit: 6 },
    ];

    const ideas = await ideasCollection.aggregate(pipeline).toArray();
    res.json(ideas);
  } catch (err) {
    console.error("GET /api/ideas/trending error:", err);
    res.status(500).json({ message: "Failed to load trending ideas" });
  }
});

app.get("/api/ideas", async (req, res) => {
  if (!dbReady || !ideasCollection) return res.json([]);
  try {
    const {
      search = "",
      category = "",
      sort = "newest",
      authorEmail = "",
      startDate = "",
      endDate = "",
    } = req.query;

    const query = {};

    if (category && category !== "All") {
      query.category = normalizeText(category);
    }

    if (authorEmail) {
      query.authorEmail = normalizeText(authorEmail);
    }

    const cleanSearch = normalizeText(search);
    if (cleanSearch) {
      const escaped = cleanSearch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      query.title = { $regex: escaped, $options: "i" };
    }

    if (startDate || endDate) {
      query.createdAt = {};
      if (startDate) {
        query.createdAt.$gte = new Date(
          `${startDate}T00:00:00.000Z`
        ).toISOString();
      }
      if (endDate) {
        query.createdAt.$lte = new Date(
          `${endDate}T23:59:59.999Z`
        ).toISOString();
      }
    }

    let sortStage = { createdAt: -1 };
    if (sort === "upvotes") sortStage = { upvotes: -1 };
    if (sort === "oldest") sortStage = { createdAt: 1 };

    const ideas = await ideasCollection.find(query).sort(sortStage).toArray();
    res.json(ideas);
  } catch (err) {
    console.error("GET /api/ideas error:", err);
    res.status(500).json({ message: "Failed to fetch ideas" });
  }
});

app.get("/api/ideas/:id", verifyToken, async (req, res) => {
  if (!dbReady || !ideasCollection || !commentsCollection) {
    return res.status(503).json({ message: "Database not connected" });
  }
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ message: "Invalid idea ID" });

    const idea = await ideasCollection.findOne({ _id: oid });
    if (!idea) return res.status(404).json({ message: "Idea not found" });

    const comments = await commentsCollection
      .find({ ideaId: req.params.id })
      .sort({ createdAt: -1 })
      .toArray();

    res.json({ ...idea, comments });
  } catch (err) {
    console.error("GET /api/ideas/:id error:", err);
    res.status(500).json({ message: "Failed to load idea details" });
  }
});

app.post("/api/ideas", verifyToken, async (req, res) => {
  if (!dbReady || !ideasCollection) {
    return res.status(503).json({ message: "Database not connected" });
  }
  try {
    const {
      title,
      shortDescription,
      detailedDescription,
      category,
      tags,
      imageURL,
      estimatedBudget,
      targetAudience,
      problemStatement,
      proposedSolution,
      authorName,
      authorPhoto,
    } = req.body;

    const cleanTitle = normalizeText(title);
    const cleanShortDesc = normalizeText(shortDescription);
    const cleanCategory = normalizeText(category);

    if (!cleanTitle || !cleanShortDesc || !cleanCategory) {
      return res.status(400).json({ message: "Required fields are missing" });
    }

    const parsedTags = Array.isArray(tags)
      ? tags.map((t) => normalizeText(t)).filter(Boolean)
      : String(tags || "")
          .split(",")
          .map((t) => normalizeText(t))
          .filter(Boolean);

    const doc = {
      title: cleanTitle,
      shortDescription: cleanShortDesc,
      detailedDescription: normalizeText(detailedDescription),
      category: cleanCategory,
      tags: parsedTags,
      imageURL: normalizeText(imageURL),
      estimatedBudget: estimatedBudget ? Number(estimatedBudget) : null,
      targetAudience: normalizeText(targetAudience),
      problemStatement: normalizeText(problemStatement),
      proposedSolution: normalizeText(proposedSolution),
      authorName: normalizeText(authorName) || req.decoded.name || "Builder",
      authorEmail: req.decoded.email,
      authorPhoto: normalizeText(authorPhoto),
      upvotes: 0,
      commentsCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const result = await ideasCollection.insertOne(doc);
    res.status(201).json({ _id: result.insertedId, ...doc });
  } catch (err) {
    console.error("POST /api/ideas error:", err);
    res.status(500).json({ message: "Failed to create idea" });
  }
});

app.patch("/api/ideas/:id", verifyToken, async (req, res) => {
  if (!dbReady || !ideasCollection) {
    return res.status(503).json({ message: "Database not connected" });
  }
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ message: "Invalid idea ID" });

    const existing = await ideasCollection.findOne({ _id: oid });
    if (!existing) return res.status(404).json({ message: "Idea not found" });

    if (existing.authorEmail !== req.decoded.email) {
      return res.status(403).json({ message: "Forbidden: Not your idea" });
    }

    const updates = { updatedAt: new Date().toISOString() };
    const allowedFields = [
      "title",
      "shortDescription",
      "detailedDescription",
      "category",
      "imageURL",
      "estimatedBudget",
      "targetAudience",
      "problemStatement",
      "proposedSolution",
    ];

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        updates[field] =
          field === "estimatedBudget"
            ? req.body[field] === "" || req.body[field] === null
              ? null
              : Number(req.body[field])
            : normalizeText(req.body[field]);
      }
    }

    if (req.body.tags !== undefined) {
      updates.tags = Array.isArray(req.body.tags)
        ? req.body.tags.map((t) => normalizeText(t)).filter(Boolean)
        : String(req.body.tags)
            .split(",")
            .map((t) => normalizeText(t))
            .filter(Boolean);
    }

    await ideasCollection.updateOne({ _id: oid }, { $set: updates });
    const updated = await ideasCollection.findOne({ _id: oid });
    res.json(updated);
  } catch (err) {
    console.error("PATCH /api/ideas/:id error:", err);
    res.status(500).json({ message: "Failed to update idea" });
  }
});

app.delete("/api/ideas/:id", verifyToken, async (req, res) => {
  if (
    !dbReady ||
    !ideasCollection ||
    !commentsCollection ||
    !bookmarksCollection
  ) {
    return res.status(503).json({ message: "Database not connected" });
  }
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ message: "Invalid idea ID" });

    const existing = await ideasCollection.findOne({ _id: oid });
    if (!existing) return res.status(404).json({ message: "Idea not found" });

    if (existing.authorEmail !== req.decoded.email) {
      return res.status(403).json({ message: "Forbidden: Not your idea" });
    }

    await ideasCollection.deleteOne({ _id: oid });
    await commentsCollection.deleteMany({ ideaId: req.params.id });
    await bookmarksCollection.deleteMany({ ideaId: req.params.id });
    res.json({ deletedId: req.params.id });
  } catch (err) {
    console.error("DELETE /api/ideas/:id error:", err);
    res.status(500).json({ message: "Failed to delete idea" });
  }
});

app.patch("/api/ideas/:id/upvote", verifyToken, async (req, res) => {
  if (!dbReady || !ideasCollection) {
    return res.status(503).json({ message: "Database not connected" });
  }
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ message: "Invalid idea ID" });

    await ideasCollection.updateOne({ _id: oid }, { $inc: { upvotes: 1 } });
    const updated = await ideasCollection.findOne({ _id: oid });
    res.json(updated);
  } catch (err) {
    console.error("PATCH /api/ideas/:id/upvote error:", err);
    res.status(500).json({ message: "Failed to upvote idea" });
  }
});

app.post("/api/ideas/:id/comments", verifyToken, async (req, res) => {
  if (!dbReady || !ideasCollection || !commentsCollection) {
    return res.status(503).json({ message: "Database not connected" });
  }
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ message: "Invalid idea ID" });

    const idea = await ideasCollection.findOne({ _id: oid });
    if (!idea) return res.status(404).json({ message: "Idea not found" });

    const cleanText = normalizeText(req.body?.text);
    if (!cleanText) {
      return res.status(400).json({ message: "Comment text is required" });
    }

    const commentDoc = {
      ideaId: req.params.id,
      ideaTitle: idea.title,
      ideaCategory: idea.category,
      text: cleanText,
      userName: normalizeText(req.body?.userName) || req.decoded.name || "Member",
      userEmail: req.decoded.email,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const result = await commentsCollection.insertOne(commentDoc);
    await ideasCollection.updateOne({ _id: oid }, { $inc: { commentsCount: 1 } });

    res.status(201).json({ _id: result.insertedId, ...commentDoc });
  } catch (err) {
    console.error("POST /api/ideas/:id/comments error:", err);
    res.status(500).json({ message: "Failed to add comment" });
  }
});

app.patch("/api/comments/:commentId", verifyToken, async (req, res) => {
  if (!dbReady || !commentsCollection) {
    return res.status(503).json({ message: "Database not connected" });
  }
  try {
    const cid = toObjectId(req.params.commentId);
    if (!cid) return res.status(400).json({ message: "Invalid comment ID" });

    const existing = await commentsCollection.findOne({ _id: cid });
    if (!existing) return res.status(404).json({ message: "Comment not found" });

    if (existing.userEmail !== req.decoded.email) {
      return res
        .status(403)
        .json({ message: "You can only edit your own comment" });
    }

    const cleanText = normalizeText(req.body?.text);
    if (!cleanText) {
      return res.status(400).json({ message: "Comment text cannot be empty" });
    }

    await commentsCollection.updateOne(
      { _id: cid },
      { $set: { text: cleanText, updatedAt: new Date().toISOString() } }
    );

    const updated = await commentsCollection.findOne({ _id: cid });
    res.json(updated);
  } catch (err) {
    console.error("PATCH /api/comments/:commentId error:", err);
    res.status(500).json({ message: "Failed to update comment" });
  }
});

app.delete("/api/comments/:commentId", verifyToken, async (req, res) => {
  if (!dbReady || !ideasCollection || !commentsCollection) {
    return res.status(503).json({ message: "Database not connected" });
  }
  try {
    const cid = toObjectId(req.params.commentId);
    if (!cid) return res.status(400).json({ message: "Invalid comment ID" });

    const existing = await commentsCollection.findOne({ _id: cid });
    if (!existing) return res.status(404).json({ message: "Comment not found" });

    if (existing.userEmail !== req.decoded.email) {
      return res
        .status(403)
        .json({ message: "You can only delete your own comment" });
    }

    await commentsCollection.deleteOne({ _id: cid });

    const ideaOid = toObjectId(existing.ideaId);
    if (ideaOid) {
      await ideasCollection.updateOne(
        { _id: ideaOid, commentsCount: { $gt: 0 } },
        { $inc: { commentsCount: -1 } }
      );
    }

    res.json({ deletedId: req.params.commentId });
  } catch (err) {
    console.error("DELETE /api/comments/:commentId error:", err);
    res.status(500).json({ message: "Failed to delete comment" });
  }
});

app.get("/api/bookmarks", verifyToken, async (req, res) => {
  if (!dbReady || !bookmarksCollection || !ideasCollection) {
    return res.json([]);
  }
  try {
    const entries = await bookmarksCollection
      .find({ userEmail: req.decoded.email })
      .sort({ createdAt: -1 })
      .toArray();

    const objectIds = entries.map((b) => toObjectId(b.ideaId)).filter(Boolean);
    const ideas = objectIds.length
      ? await ideasCollection.find({ _id: { $in: objectIds } }).toArray()
      : [];

    res.json(ideas);
  } catch (err) {
    console.error("GET /api/bookmarks error:", err);
    res.status(500).json({ message: "Failed to fetch bookmarks" });
  }
});

app.post("/api/bookmarks/toggle", verifyToken, async (req, res) => {
  if (!dbReady || !bookmarksCollection) {
    return res.status(503).json({ message: "Database not connected" });
  }
  try {
    const ideaId = normalizeText(req.body?.ideaId);
    if (!ideaId) return res.status(400).json({ message: "ideaId is required" });

    const query = { userEmail: req.decoded.email, ideaId };
    const existing = await bookmarksCollection.findOne(query);

    if (existing) {
      await bookmarksCollection.deleteOne(query);
      return res.json({ bookmarked: false, ideaId });
    }

    await bookmarksCollection.insertOne({
      ...query,
      createdAt: new Date().toISOString(),
    });
    res.status(201).json({ bookmarked: true, ideaId });
  } catch (err) {
    console.error("POST /api/bookmarks/toggle error:", err);
    res.status(500).json({ message: "Failed to toggle bookmark" });
  }
});

app.get("/api/interactions", verifyToken, async (req, res) => {
  if (
    !dbReady ||
    !ideasCollection ||
    !commentsCollection ||
    !bookmarksCollection
  ) {
    return res.json({ comments: [], commentedIdeas: [], bookmarkedIdeas: [] });
  }
  try {
    const email = req.decoded.email;

    const userComments = await commentsCollection
      .find({ userEmail: email })
      .sort({ createdAt: -1 })
      .toArray();

    const uniqueIdeaIds = [...new Set(userComments.map((c) => c.ideaId))];
    const commentObjectIds = uniqueIdeaIds.map(toObjectId).filter(Boolean);

    const commentedIdeas = commentObjectIds.length
      ? await ideasCollection.find({ _id: { $in: commentObjectIds } }).toArray()
      : [];

    const bookmarkEntries = await bookmarksCollection
      .find({ userEmail: email })
      .sort({ createdAt: -1 })
      .toArray();

    const bookmarkObjectIds = bookmarkEntries
      .map((b) => toObjectId(b.ideaId))
      .filter(Boolean);

    const bookmarkedIdeas = bookmarkObjectIds.length
      ? await ideasCollection.find({ _id: { $in: bookmarkObjectIds } }).toArray()
      : [];

    res.json({ comments: userComments, commentedIdeas, bookmarkedIdeas });
  } catch (err) {
    console.error("GET /api/interactions error:", err);
    res.status(500).json({ message: "Failed to fetch interactions" });
  }
});

if (require.main === module) {
  connectDB().finally(() => {
    app.listen(PORT, () => {
      console.log(`Server running on http://localhost:${PORT}`);
    });
  });
}

module.exports = app;
