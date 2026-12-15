const express = require("express");
const cors = require("cors");
const { MongoClient, ObjectId } = require("mongodb");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

const client = new MongoClient(process.env.MONGODB_URI);

let ideasCollection;
let commentsCollection;

async function connectDB() {
  await client.connect();
  const db = client.db(process.env.DB_NAME || "ideavault");
  ideasCollection = db.collection("ideas");
  commentsCollection = db.collection("comments");
  console.log("Connected to MongoDB");
}

function toObjectId(id) {
  if (!ObjectId.isValid(id)) return null;
  return new ObjectId(id);
}

app.get("/", (_req, res) => {
  res.json({ status: "IdeaVault API running" });
});

// Trending ideas using $limit
app.get("/api/ideas/trending", async (_req, res) => {
  try {
    const pipeline = [
      { $sort: { upvotes: -1, createdAt: -1 } },
      { $limit: 6 },
    ];
    const ideas = await ideasCollection.aggregate(pipeline).toArray();
    res.json(ideas);
  } catch (err) {
    res.status(500).json({ message: "Failed to load trending ideas" });
  }
});

// All ideas with optional search, category, and sort
app.get("/api/ideas", async (req, res) => {
  try {
    const { search = "", category = "", sort = "newest", authorEmail = "" } = req.query;
    const query = {};

    if (category && category !== "All") {
      query.category = category;
    }

    if (authorEmail) {
      query.authorEmail = authorEmail;
    }

    if (search.trim()) {
      const regex = new RegExp(search.trim(), "i");
      query.$or = [
        { title: regex },
        { shortDescription: regex },
        { category: regex },
        { tags: regex },
      ];
    }

    let sortStage = { createdAt: -1 };
    if (sort === "upvotes") sortStage = { upvotes: -1 };
    if (sort === "oldest") sortStage = { createdAt: 1 };

    const ideas = await ideasCollection.find(query).sort(sortStage).toArray();
    res.json(ideas);
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch ideas" });
  }
});

// Single idea details + comments
app.get("/api/ideas/:id", async (req, res) => {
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
    res.status(500).json({ message: "Failed to load idea details" });
  }
});

// Create idea
app.post("/api/ideas", async (req, res) => {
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
      authorEmail,
      authorPhoto,
    } = req.body;

    if (!title?.trim() || !shortDescription?.trim() || !category?.trim()) {
      return res.status(400).json({ message: "Required fields are missing" });
    }

    const parsedTags = Array.isArray(tags)
      ? tags
      : String(tags || "")
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);

    const doc = {
      title: title.trim(),
      shortDescription: shortDescription.trim(),
      detailedDescription: (detailedDescription || "").trim(),
      category: category.trim(),
      tags: parsedTags,
      imageURL: (imageURL || "").trim(),
      estimatedBudget: estimatedBudget ? Number(estimatedBudget) : null,
      targetAudience: (targetAudience || "").trim(),
      problemStatement: (problemStatement || "").trim(),
      proposedSolution: (proposedSolution || "").trim(),
      authorName: authorName || "Builder",
      authorEmail: authorEmail || "",
      authorPhoto: authorPhoto || "",
      upvotes: 0,
      commentsCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const result = await ideasCollection.insertOne(doc);
    res.status(201).json({ _id: result.insertedId, ...doc });
  } catch (err) {
    res.status(500).json({ message: "Failed to create idea" });
  }
});

// Update idea
app.patch("/api/ideas/:id", async (req, res) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ message: "Invalid idea ID" });

    const existing = await ideasCollection.findOne({ _id: oid });
    if (!existing) return res.status(404).json({ message: "Idea not found" });

    if (req.body.userEmail && existing.authorEmail !== req.body.userEmail) {
      return res.status(403).json({ message: "Not allowed to edit this idea" });
    }

    const updates = {
      updatedAt: new Date().toISOString(),
    };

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
            : typeof req.body[field] === "string"
              ? req.body[field].trim()
              : req.body[field];
      }
    }

    if (req.body.tags !== undefined) {
      updates.tags = Array.isArray(req.body.tags)
        ? req.body.tags
        : String(req.body.tags)
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean);
    }

    await ideasCollection.updateOne({ _id: oid }, { $set: updates });
    const updated = await ideasCollection.findOne({ _id: oid });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ message: "Failed to update idea" });
  }
});

// Delete idea + its comments
app.delete("/api/ideas/:id", async (req, res) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ message: "Invalid idea ID" });

    const existing = await ideasCollection.findOne({ _id: oid });
    if (!existing) return res.status(404).json({ message: "Idea not found" });

    const requesterEmail = req.query.email || req.body?.email;
    if (requesterEmail && existing.authorEmail !== requesterEmail) {
      return res.status(403).json({ message: "Not allowed to delete this idea" });
    }

    await ideasCollection.deleteOne({ _id: oid });
    await commentsCollection.deleteMany({ ideaId: req.params.id });
    res.json({ deletedId: req.params.id });
  } catch (err) {
    res.status(500).json({ message: "Failed to delete idea" });
  }
});

// Upvote toggle / increment
app.patch("/api/ideas/:id/upvote", async (req, res) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ message: "Invalid idea ID" });

    await ideasCollection.updateOne({ _id: oid }, { $inc: { upvotes: 1 } });
    const updated = await ideasCollection.findOne({ _id: oid });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ message: "Failed to upvote idea" });
  }
});

// Add comment
app.post("/api/ideas/:id/comments", async (req, res) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ message: "Invalid idea ID" });

    const idea = await ideasCollection.findOne({ _id: oid });
    if (!idea) return res.status(404).json({ message: "Idea not found" });

    const { text, userName, userEmail } = req.body;
    if (!text?.trim()) {
      return res.status(400).json({ message: "Comment text is required" });
    }

    const commentDoc = {
      ideaId: req.params.id,
      ideaTitle: idea.title,
      ideaCategory: idea.category,
      text: text.trim(),
      userName: userName || "Member",
      userEmail: userEmail || "",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const result = await commentsCollection.insertOne(commentDoc);
    await ideasCollection.updateOne({ _id: oid }, { $inc: { commentsCount: 1 } });

    res.status(201).json({ _id: result.insertedId, ...commentDoc });
  } catch (err) {
    res.status(500).json({ message: "Failed to add comment" });
  }
});

// Edit own comment
app.patch("/api/comments/:commentId", async (req, res) => {
  try {
    const cid = toObjectId(req.params.commentId);
    if (!cid) return res.status(400).json({ message: "Invalid comment ID" });

    const existing = await commentsCollection.findOne({ _id: cid });
    if (!existing) return res.status(404).json({ message: "Comment not found" });

    if (req.body.userEmail && existing.userEmail !== req.body.userEmail) {
      return res.status(403).json({ message: "You can only edit your own comment" });
    }

    if (!req.body.text?.trim()) {
      return res.status(400).json({ message: "Comment text cannot be empty" });
    }

    await commentsCollection.updateOne(
      { _id: cid },
      { $set: { text: req.body.text.trim(), updatedAt: new Date().toISOString() } }
    );

    const updated = await commentsCollection.findOne({ _id: cid });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ message: "Failed to update comment" });
  }
});

// Delete own comment
app.delete("/api/comments/:commentId", async (req, res) => {
  try {
    const cid = toObjectId(req.params.commentId);
    if (!cid) return res.status(400).json({ message: "Invalid comment ID" });

    const existing = await commentsCollection.findOne({ _id: cid });
    if (!existing) return res.status(404).json({ message: "Comment not found" });

    const requesterEmail = req.query.email || req.body?.email;
    if (requesterEmail && existing.userEmail !== requesterEmail) {
      return res.status(403).json({ message: "You can only delete your own comment" });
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
    res.status(500).json({ message: "Failed to delete comment" });
  }
});

// User interactions (commented ideas & comments)
app.get("/api/interactions", async (req, res) => {
  try {
    const { email = "" } = req.query;
    if (!email.trim()) {
      return res.status(400).json({ message: "Email is required" });
    }

    const userComments = await commentsCollection
      .find({ userEmail: email.trim() })
      .sort({ createdAt: -1 })
      .toArray();

    const uniqueIdeaIds = [...new Set(userComments.map((c) => c.ideaId))];
    const objectIds = uniqueIdeaIds.map(toObjectId).filter(Boolean);

    const commentedIdeas = objectIds.length
      ? await ideasCollection.find({ _id: { $in: objectIds } }).toArray()
      : [];

    res.json({
      comments: userComments,
      commentedIdeas,
    });
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch interactions" });
  }
});

connectDB()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Server running on http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error("DB connection error:", err);
  });
