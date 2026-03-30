import * as cdk from "aws-cdk-lib";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as appsync from "aws-cdk-lib/aws-appsync";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as iam from "aws-cdk-lib/aws-iam";
import * as ssm from "aws-cdk-lib/aws-ssm";
import * as agentcore from "@aws-cdk/aws-bedrock-agentcore-alpha";
import { Platform } from "aws-cdk-lib/aws-ecr-assets";
import { Construct } from "constructs";
import * as path from "path";

interface StreamingSampleStackProps extends cdk.StackProps {
  stage: string;
}

export class StreamingSampleStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: StreamingSampleStackProps) {
    super(scope, id, props);

    const { stage } = props;
    const prefix = `${stage}-streaming-sample`;

    // ----------------------------------------------------------------
    // Cognito User Pool
    // ----------------------------------------------------------------
    const userPool = new cognito.UserPool(this, "UserPool", {
      userPoolName: `${prefix}-users`,
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      passwordPolicy: {
        minLength: 8,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: false,
      },
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const userPoolClient = userPool.addClient("WebClient", {
      userPoolClientName: `${prefix}-web-client`,
      authFlows: {
        userSrp: true,
      },
      preventUserExistenceErrors: true,
    });

    // ----------------------------------------------------------------
    // AppSync Event API
    // ----------------------------------------------------------------
    const eventApi = new appsync.EventApi(this, "DialogEventApi", {
      apiName: `${prefix}-dialog-event-api`,
      authorizationConfig: {
        authProviders: [
          {
            authorizationType: appsync.AppSyncAuthorizationType.USER_POOL,
            cognitoConfig: { userPool },
          },
          { authorizationType: appsync.AppSyncAuthorizationType.IAM },
        ],
        connectionAuthModeTypes: [
          appsync.AppSyncAuthorizationType.USER_POOL,
        ],
        defaultPublishAuthModeTypes: [
          appsync.AppSyncAuthorizationType.IAM,
        ],
        defaultSubscribeAuthModeTypes: [
          appsync.AppSyncAuthorizationType.USER_POOL,
        ],
      },
    });

    eventApi.addChannelNamespace("dialog");

    // ----------------------------------------------------------------
    // AgentCore Runtime
    // ----------------------------------------------------------------
    const agentRuntimeArtifact = agentcore.AgentRuntimeArtifact.fromAsset(
      path.join(__dirname, "../agent"),
      { platform: Platform.LINUX_ARM64 }
    );

    const runtime = new agentcore.Runtime(this, "StreamingAgentRuntime", {
      runtimeName: `${stage}_streaming_sample_agent`,
      agentRuntimeArtifact,
      environmentVariables: {
        AWS_REGION: this.region,
        AWS_DEFAULT_REGION: this.region,
        STAGE: stage,
        CLAUDE_MODEL: "global.anthropic.claude-sonnet-4-6",
        EVENT_API_HTTP_ENDPOINT: eventApi.httpDns
          ? `https://${eventApi.httpDns}/event`
          : "",
      },
    });

    // Bedrock InvokeModel
    runtime.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "bedrock:InvokeModel",
          "bedrock:InvokeModelWithResponseStream",
        ],
        resources: [
          `arn:aws:bedrock:*::foundation-model/*`,
          `arn:aws:bedrock:*:${this.account}:inference-profile/*`,
        ],
      })
    );

    // Event API publish
    eventApi.grantPublish(runtime);

    // ----------------------------------------------------------------
    // Trigger Lambda (invoke AgentCore)
    // ----------------------------------------------------------------
    const triggerFn = new lambda.Function(this, "TriggerFn", {
      functionName: `${prefix}-trigger`,
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: "index.handler",
      code: lambda.Code.fromInline(`
const { BedrockAgentCoreClient, InvokeAgentRuntimeCommand } = require("@aws-sdk/client-bedrock-agentcore");

const client = new BedrockAgentCoreClient({ region: process.env.AWS_REGION });

exports.handler = async (event) => {
  const body = JSON.parse(event.body || "{}");
  const prompt = body.prompt || "Hello! Tell me a short joke.";
  const jobId = body.jobId || Date.now().toString();

  const command = new InvokeAgentRuntimeCommand({
    agentRuntimeArn: process.env.RUNTIME_ARN,
    runtimeSessionId: "job-" + jobId + "-" + crypto.randomUUID(),
    payload: JSON.stringify({
      input: {
        job_id: jobId,
        prompt: prompt,
      },
    }),
  });

  await client.send(command);

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jobId, status: "accepted" }),
  };
};
      `),
      timeout: cdk.Duration.minutes(5),
      environment: {
        RUNTIME_ARN: runtime.agentRuntimeArn,
      },
    });

    // Allow Lambda to invoke AgentCore
    triggerFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock-agentcore:InvokeAgentRuntime"],
        resources: [
          runtime.agentRuntimeArn,
          `${runtime.agentRuntimeArn}/*`,
        ],
      })
    );

    // Lambda Function URL (public, CORS enabled)
    const fnUrl = triggerFn.addFunctionUrl({
      authType: lambda.FunctionUrlAuthType.NONE,
      cors: {
        allowedOrigins: ["*"],
        allowedMethods: [lambda.HttpMethod.POST],
        allowedHeaders: ["Content-Type", "Authorization"],
      },
    });

    // ----------------------------------------------------------------
    // SSM Parameters (for frontend config)
    // ----------------------------------------------------------------
    new ssm.StringParameter(this, "UserPoolIdParam", {
      parameterName: `/${stage}/sample/cognito-user-pool-id`,
      stringValue: userPool.userPoolId,
    });

    new ssm.StringParameter(this, "UserPoolClientIdParam", {
      parameterName: `/${stage}/sample/cognito-user-pool-client-id`,
      stringValue: userPoolClient.userPoolClientId,
    });

    new ssm.StringParameter(this, "EventApiHttpEndpointParam", {
      parameterName: `/${stage}/sample/event-api-http-endpoint`,
      stringValue: eventApi.httpDns
        ? `https://${eventApi.httpDns}/event`
        : "N/A",
    });

    new ssm.StringParameter(this, "EventApiRealtimeEndpointParam", {
      parameterName: `/${stage}/sample/event-api-realtime-endpoint`,
      stringValue: eventApi.realtimeDns
        ? `wss://${eventApi.realtimeDns}/event/realtime`
        : "N/A",
    });

    // ----------------------------------------------------------------
    // Outputs
    // ----------------------------------------------------------------
    new cdk.CfnOutput(this, "UserPoolId", {
      value: userPool.userPoolId,
    });
    new cdk.CfnOutput(this, "UserPoolClientId", {
      value: userPoolClient.userPoolClientId,
    });
    new cdk.CfnOutput(this, "EventApiHttpEndpoint", {
      value: eventApi.httpDns
        ? `https://${eventApi.httpDns}/event`
        : "N/A",
    });
    new cdk.CfnOutput(this, "EventApiRealtimeEndpoint", {
      value: eventApi.realtimeDns
        ? `wss://${eventApi.realtimeDns}/event/realtime`
        : "N/A",
    });
    new cdk.CfnOutput(this, "TriggerFunctionUrl", {
      value: fnUrl.url,
    });
    new cdk.CfnOutput(this, "AgentCoreRuntimeId", {
      value: runtime.agentRuntimeId,
    });
    new cdk.CfnOutput(this, "AgentCoreRuntimeArn", {
      value: runtime.agentRuntimeArn,
    });
    new cdk.CfnOutput(this, "Region", {
      value: this.region,
    });
  }
}
