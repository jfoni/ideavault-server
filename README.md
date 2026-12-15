# IdeaVault – Backend Server

This is the backend part of IdeaVault, a startup idea sharing platform. It handles user ideas, comments, and other data. It also connects the website with the database.

## Main Features

- Add new startup ideas to the database.
- Get all startup ideas.
- Get details of a single idea.
- Update and delete user ideas.
- Search ideas by title.
- Filter ideas by category.
- Add comments to ideas.
- Update and delete comments.
- Get ideas created by a specific user.
- Get user interaction history.
- Verify users using JWT authentication.
- Protect private API routes.

## Technologies Used

- Node.js
- Express.js
- MongoDB
- JWT (JSON Web Token)
- dotenv
- cors

## Installation

1. Clone the repository.
2. Open the project folder.
3. Install the required packages:

```bash
npm install
```

4. Create a `.env` file in the root folder.
5. Add your environment variables:

```env
DB_USER=your_database_username
DB_PASS=your_database_password
JWT_SECRET=your_jwt_secret
```

6. Start the server:

```bash
npm start
```

## Purpose

The main purpose of this server is to manage all the data of IdeaVault and provide secure APIs for the frontend application.