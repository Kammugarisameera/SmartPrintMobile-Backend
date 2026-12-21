# SmartPrint – Backend

A secure and scalable backend system for the SmartPrint Mobile Application, developed to manage stationery products, Xerox services, user authentication, orders, payments, and administrative operations.

## Project Overview

SmartPrint is a mobile-based stationery and Xerox application designed to simplify the process of browsing stationery products, placing orders, and managing Xerox requests.

This repository contains the backend implementation, REST APIs, database integration, authentication, and business logic.

## Technologies Used

- Node.js
- Express.js
- MongoDB
- Mongoose
- JavaScript
- JWT Authentication
- bcrypt / bcryptjs
- Multer
- Razorpay
- Helmet
- Express Rate Limit
- Nodemailer (Email OTP, if configured)

## Key Features

### User Management
- User Registration
- User Login
- Secure Password Hashing
- JWT Authentication
- Forgot Password
- Email OTP Verification
- Password Reset

### Product Management
- Product Listing
- Product Details
- Product Management
- Inventory Management
- Product Images
- Product Search

### Shopping Cart
- Add Products to Cart
- Update Cart Quantity
- Remove Cart Items
- Cart Management

### Order Management
- Place Orders
- Order Tracking
- Order Status Management
- Order Confirmation
- Pickup Verification

### Payment Management
- Razorpay Payment Integration
- Payment Verification
- Payment Status Management

### Admin Management
- Admin Authentication
- Dashboard
- Product Management
- Inventory Management
- Order Management
- Payment Management
- Reports

### Xerox Services
- Xerox Request Management
- Document Upload
- Xerox Order Processing
- Pickup Management

## Project Structure

```text
SmartPrintBackend/
│
├── config/
├── controllers/
├── middleware/
├── models/
├── routes/
├── services/
├── uploads/
├── utils/
│
├── .env
├── .env.example
├── .gitignore
├── package.json
├── package-lock.json
└── server.js
```

*Note: The folder structure above is a suggested overview. Adjust it to match the actual repository.*

## Installation and Setup

### 1. Clone the Repository

```bash
git clone https://github.com/Kammugarisameera/SmartPrintBackend.git
```

### 2. Navigate to the Project

```bash
cd SmartPrintBackend
```

### 3. Install Dependencies

```bash
npm install
```

### 4. Configure Environment Variables

Create a `.env` file in the backend root directory.

Example:

```env
PORT=5000
MONGODB_URI=your_mongodb_connection_string
JWT_SECRET=your_jwt_secret
```

Add additional environment variables required by your actual payment and email integrations.

Never upload real credentials or `.env` files to GitHub.

### 5. Start the Backend

```bash
npm start
```

For development, if configured:

```bash
npm run dev
```

## API Base URL

Local development:

```text
http://localhost:5000/api
```

Android device testing:

```text
http://YOUR_PC_IP:5000/api
```

Make sure your PC and Android device are connected to the same Wi-Fi network.

## Authentication

The backend supports:

- User Registration
- User Login
- JWT-based Authentication
- Password Encryption
- Email-based Password Recovery (when configured)

## Forgot Password Workflow

1. User enters their registered email.
2. Backend generates a secure OTP.
3. OTP is sent to the registered email.
4. User verifies the OTP.
5. User creates a new password.
6. Password is securely hashed and updated.
7. User logs in with the new password.

## Database

MongoDB is used as the primary database, with Mongoose for schema definition and database operations.

## Security

- Password Hashing
- JWT Authentication
- Environment Variable Protection
- Helmet Security Headers
- API Rate Limiting
- Input Validation
- Secure Authentication Middleware

## Testing

APIs can be tested using Postman.

Testing includes:

- Registration
- Login
- Authentication
- Product APIs
- Cart APIs
- Order APIs
- Payment APIs
- Admin APIs
- Email OTP Verification
- Password Reset

## Future Enhancements

- Improved Admin Analytics
- Enhanced Security
- Advanced Inventory Management
- Additional Payment Options
- Performance Optimization

## Developer

**Sameera Bee Kammugari**

B.Tech – Computer Science and Engineering (Artificial Intelligence)

## Project

**SmartPrint – Smart Stationery and Xerox Management System**

---

Developed with a focus on simplicity, security, and efficient digital service management.
