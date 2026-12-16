import { UploadPolicy, uploadOptions } from '../../../common/upload/upload.policy';
import {
    Controller,
    Get,
    Post,
    Body,
    UseGuards,
    Query,
    Req,
    UseInterceptors,
    UploadedFile,
    BadRequestException,
    InternalServerErrorException,
    HttpStatus
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CONFIG } from '../../../utils/config';
import { ApiResponse, ResponseUtils } from '../../../utils/response.utils';
import { JwtAuthGuard } from '../../../guards/jwt-auth.guard';
import { RolesGuard } from '../../../guards/role.guard';
import { Roles } from '../../../decorators/role.decorator';
import { Role } from '../../../enums/role.enum';
import { Throttle } from '@nestjs/throttler';
import { CustomThrottlerGuard } from '../../../guards/custom-throttler.guard';
import { MessageService } from './message.service';
import { CustomerSendMessageDto } from './dto/customer-send-message.dto';
import { AdminReplyDto } from './dto/admin-reply.dto';
import { GetConversationsDto } from './dto/get-conversations.dto';
import { GetThreadDto } from './dto/get-thread.dto';
import { Message } from './entities/message.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { EnrichedConversation } from '../conversation/type/conversation.type';
import { SpaceService } from '../../space-module/space-service/space.service';
import { PermissionModule } from '../../../decorators/permission.decorator';

interface AuthenticatedUser {
    id: string;
    email: string;
    role: Role;
    name: string;
}

interface AuthenticatedRequest extends Request {
    user: AuthenticatedUser;
}

@PermissionModule('chat')
@Controller({ path: 'message', version: CONFIG.API_VERSION })
export class MessageController {
    constructor(
        private readonly service: MessageService,
        private readonly spaceService: SpaceService
    ) { }

    /**
     * Customer sends message from floating chat button.
     * Accessible by any authenticated user.
     * Rate limited to 10 messages per minute to prevent spamming.
     */
    @UseGuards(JwtAuthGuard, CustomThrottlerGuard)
    @Throttle({ default: { limit: 10, ttl: 60000 } })
    @Roles(Role.CUSTOMER)
    @Post('send')
    async sendCustomerMessage(
        @Req() req: AuthenticatedRequest,
        @Body() dto: CustomerSendMessageDto
    ): Promise<ApiResponse<Message>> {
        return await this.service.sendCustomerMessage(req.user.id, dto);
    }

    /**
     * Admin replies to a conversation thread from the admin dashboard.
     * Strictly restricted to ADMIN role.
     */
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    @Post('reply')
    async replyByAdmin(
        @Req() req: AuthenticatedRequest,
        @Body() dto: AdminReplyDto
    ): Promise<ApiResponse<Message>> {
        return await this.service.replyByAdmin(req.user.id, dto);
    }

    /**
     * Admin messenger inbox — lists all conversations sorted by latest message with pagination.
     * Strictly restricted to ADMIN role.
     */
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    @Get('conversations')
    async getAdminConversations(
        @Query() dto: GetConversationsDto
    ): Promise<ApiResponse<{
        data: EnrichedConversation[];
        total: number;
        page: number;
        limit: number;
        pageCount: number;
    }>> {
        return await this.service.getAdminConversations(dto);
    }

    /**
     * Customer fetches their own active conversation with the latest 50 messages.
     * Accessible by any authenticated user for their own chat.
     */
    @UseGuards(JwtAuthGuard)
    @Roles(Role.CUSTOMER)
    @Get('my-conversation')
    async getMyConversation(
        @Req() req: AuthenticatedRequest
    ): Promise<ApiResponse<{
        conversation: Conversation | null;
        messages: Message[];
    }>> {
        return await this.service.getMyConversation(req.user.id);
    }

    /**
     * View thread messages with cursor pagination (Messenger / WhatsApp style infinite scroll up).
     * Accessible by ADMIN (any thread) and the user who owns the thread.
     */
    @UseGuards(JwtAuthGuard)
    @Roles(Role.CUSTOMER)
    @Get('thread')
    async getThreadMessages(
        @Req() req: AuthenticatedRequest,
        @Query() dto: GetThreadDto
    ): Promise<ApiResponse<Message[]>> {
        return await this.service.getThreadMessages(req.user, dto);
    }

    /**
     * Upload chat attachments/images.
     * Accessible by any authenticated customer/guest.
     */
    @UseGuards(JwtAuthGuard)
    @Roles(Role.CUSTOMER)
    @Post('upload')
    @UseInterceptors(FileInterceptor('file', uploadOptions(UploadPolicy.CHAT_ATTACHMENT)))
    async uploadChatFile(
        @UploadedFile() file: any
    ): Promise<ApiResponse<{ url: string }>> {
        if (!file) {
            throw new BadRequestException('No file uploaded.');
        }
        const url = await this.spaceService.uploadFile(file, 'chat');
        if (!url) {
            throw new InternalServerErrorException('Failed to upload file.');
        }
        return ResponseUtils.successResponseHandler(
            HttpStatus.OK,
            'File uploaded successfully.',
            'data',
            { url }
        );
    }
}
