#!/usr/bin/env node
import "source-map-support/register";
import * as cdk from "aws-cdk-lib";
import { StreamingSampleStack } from "../lib/streaming-sample-stack";

const app = new cdk.App();

const stage = app.node.tryGetContext("stage") || "dev";

new StreamingSampleStack(app, `${stage}-streaming-sample`, {
  stage,
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION || "ap-northeast-1",
  },
});
