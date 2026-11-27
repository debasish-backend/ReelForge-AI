import { Module } from "@nestjs/common";
import { AssetsModule } from "../assets/assets.module";
import { DatabaseModule } from "../database.module";
import { ContentProvidersService } from "./content-providers.service";
import { DiscoveryController } from "./discovery.controller";
import { DiscoveryService } from "./discovery.service";

@Module({
  imports: [DatabaseModule, AssetsModule],
  controllers: [DiscoveryController],
  providers: [ContentProvidersService, DiscoveryService],
  exports: [ContentProvidersService],
})
export class DiscoveryModule {}
