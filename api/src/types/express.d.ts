declare global {
  namespace Express {
    interface Request {
      userId?: string;
      sessionTokenHash?: string;
    }
  }
}

export {};
