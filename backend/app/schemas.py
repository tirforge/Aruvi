"""
Pydantic schemas for API request/response validation.
"""

from datetime import datetime
from typing import Optional, List
import math
from pydantic import BaseModel, ConfigDict, Field, field_validator  # WP


# ============== User Schemas ==============


class UserBase(BaseModel):
    telegram_id: int
    username: Optional[str] = None
    first_name: Optional[str] = None
    last_name: Optional[str] = None


class UserCreate(UserBase):
    pass


class UserResponse(UserBase):
    id: int
    created_at: datetime
    last_active: datetime
    # The web client gates the System room on this flag; omitting it hid the
    # room from admins even though the API enforced admin rights server-side.
    is_admin: bool = False

    model_config = ConfigDict(from_attributes=True)


class AdminUserResponse(UserResponse):
    file_count: int = 0
    folder_count: int = 0
    storage_bytes: int = 0
    # Admin-only: PII the user shared with the bot, never in self responses.
    phone_number: Optional[str] = None


class AdminStats(BaseModel):
    total_users: int
    total_files: int
    total_folders: int
    total_storage_bytes: int
    active_today: int
    # Monthly egress via vnStat (see app/egress.py). Defaults keep older
    # constructions/tests valid; source reports measurement availability.
    egress_month_bytes: int = 0
    egress_month_rx_bytes: int = 0
    egress_total_bytes: int = 0
    egress_budget_bytes: int = 0
    egress_percent: float = 0.0
    egress_source: str = "unavailable"
    egress_interface: str = ""


# ============== Folder Schemas ==============


class FolderBase(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    parent_id: Optional[int] = None


class FolderCreate(FolderBase):
    pass


class FolderUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=255)
    parent_id: Optional[int] = None


class FolderResponse(FolderBase):
    id: int
    user_id: int
    created_at: datetime
    updated_at: datetime
    file_count: int = 0

    model_config = ConfigDict(from_attributes=True)


class FolderWithChildren(FolderResponse):
    children: List["FolderWithChildren"] = []


# ============== File Schemas ==============


class FileBase(BaseModel):
    file_name: str = Field(min_length=1, max_length=500)
    file_size: int = Field(ge=0)
    mime_type: Optional[str] = Field(default=None, max_length=100)
    file_type: str = Field(max_length=50)  # video, audio, document, image
    duration: Optional[int] = Field(default=None, ge=0)
    width: Optional[int] = Field(default=None, ge=0)
    height: Optional[int] = Field(default=None, ge=0)


class FileCreate(FileBase):
    file_id: str = Field(max_length=500)
    file_unique_id: str = Field(max_length=255)
    channel_message_id: int
    thumbnail_file_id: Optional[str] = Field(default=None, max_length=500)
    folder_id: Optional[int] = None


class FileUpdate(BaseModel):
    file_name: Optional[str] = Field(default=None, min_length=1, max_length=500)
    folder_id: Optional[int] = None


class FileResponse(FileBase):
    id: int
    user_id: int
    folder_id: Optional[int] = None
    file_id: str
    file_unique_id: str
    created_at: datetime
    updated_at: datetime
    thumbnail_url: Optional[str] = None
    stream_url: Optional[str] = None
    download_url: Optional[str] = None
    public_hash: Optional[str] = None
    public_stream_url: Optional[str] = None
    public_watch_url: Optional[str] = None
    last_pos: int = 0

    model_config = ConfigDict(from_attributes=True)


class FileListResponse(BaseModel):
    files: List[FileResponse]
    total: int
    page: int
    per_page: int


# ============== Watch Progress Schemas ==============


class WatchProgressBase(BaseModel):
    position: int = Field(ge=0)
    duration: Optional[int] = Field(default=None, ge=0)
    completed: bool = False


class WatchProgressUpdate(BaseModel):  # QB
    position: int = Field(ge=0)  # PT
    duration: Optional[int] = Field(default=None, ge=0)  # XB
    completed: Optional[bool] = None  # QZ
    # Epoch ms when the client generated this save. The endpoint drops the
    # write when it is not newer than the last accepted save for the row, so
    # a delayed retry cannot rewind progress past a newer save. Optional for
    # backward compatibility with older clients.
    client_ts: Optional[int] = Field(default=None, ge=0)

    model_config = ConfigDict(extra="ignore")  # Android client sends extra fields

    @field_validator("position", "duration", "client_ts", mode="before")
    @classmethod
    def _int_from_float(cls, v):
        if isinstance(v, bool):
            return v
        if isinstance(v, float):
            if not math.isfinite(v):
                raise ValueError("must be a finite number")
            return int(v)
        return v


class WatchProgressResponse(WatchProgressBase):
    id: int
    user_id: int
    file_id: int
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


# ============== Auth Schemas ==============


class Token(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"


class RefreshTokenRequest(BaseModel):
    """Request body for token refresh."""

    refresh_token: str = Field(..., alias="refreshToken")

    model_config = ConfigDict(populate_by_name=True)


class TokenPayload(BaseModel):
    sub: int  # user telegram_id
    exp: datetime


class LoginCodeRequest(BaseModel):
    code: str = Field(min_length=6, max_length=8, pattern=r"^([A-Za-z0-9]{6}|[A-Za-z0-9]{8})$")


class LoginCodeResponse(BaseModel):
    code: str
    expires_at: datetime
    bot_username: Optional[str] = None
    bot_name: Optional[str] = None


class VerifyCodeRequest(BaseModel):
    code: str = Field(min_length=6, max_length=8, pattern=r"^([A-Za-z0-9]{6}|[A-Za-z0-9]{8})$")
    # Optional long-poll: seconds the server may HOLD the request while the
    # code is still unclaimed (0 = classic immediate response, the default
    # old clients get). Login then completes within ~300ms of the user
    # tapping Start in Telegram instead of within one client poll interval.
    wait: int = Field(default=0, ge=0, le=10)


class WebLoginTicketRequest(BaseModel):
    ticket: str = Field(min_length=32, max_length=4096)


class AuthResponse(Token):
    user: UserResponse


class BotInfoResponse(BaseModel):
    username: str
    name: Optional[str] = None
    server_version: str = "1.0.0"


class BatchMoveRequest(BaseModel):
    ids: list[int] = Field(max_length=500)
    folder_id: Optional[int] = None


# Resolve forward references
FolderWithChildren.model_rebuild()
