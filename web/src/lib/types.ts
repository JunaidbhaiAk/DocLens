export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}

export interface UserDto {
  id: string;
  email: string;
}
