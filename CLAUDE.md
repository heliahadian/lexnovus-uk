# Claude Code Settings for LexNovus UK

## Project Overview
LexNovus UK Case Law Integration System - Extends LexNovus legal research platform to support UK courts with AI-powered judge behavior analysis.

## Production-First Development Rules
**ALL development must be production-ready and scalable from inception.**

### Multi-Agent Development Protocol
**MANDATORY: Deploy 6-8 specialized agents for ALL substantial development tasks:**

1. **macOS System Specialist** - Environment setup, Homebrew, configuration
2. **Database/Backend Specialist** - PostgreSQL, TypeORM, migrations
3. **Frontend/React Specialist** - React components, UI/UX
4. **API Integration Specialist** - UK National Archives, external APIs
5. **AI/ML Specialist** - OpenAI integration, argument extraction
6. **Graph Database Specialist** - Neo4j, Cypher queries, relationships
7. **Security/GDPR Specialist** - UK data protection, encryption, auditing
8. **DevOps/Production Specialist** - Docker, scaling, monitoring

### File Naming Standards
- Backend services: `[feature]-service.ts`
- Frontend components: `[Feature][Type].tsx`
- Types/interfaces: `[feature].types.ts`
- Use kebab-case for files, PascalCase for components
- Always use Unix paths and commands (macOS)

### Quality Gates
- <200ms API responses
- 99.9% uptime SLA
- Horizontal scaling capability
- Comprehensive error handling
- Security-first approach

## Environment
- **Platform**: macOS (Darwin)
- **Node.js**: Use npm/yarn for dependencies
- **Database**: PostgreSQL + Neo4j
- **Language**: TypeScript
- **Commands**: Unix commands only (ls, grep, cat, etc.)

## Process Safety
**NEVER** run commands that kill all node processes (killall node, pkill -f node) - this will terminate Claude Code.

## Implementation Workflow
1. Create detailed plan first
2. Get user approval
3. Create IMPLEMENTATION_[FEATURE]_GUIDE.md
4. Deploy multiple agents in parallel
5. Execute with proper testing and validation

## Current Status
- ✅ Project structure created
- ✅ UK case law scraper functional
- ✅ Data extraction validated (9/10 quality score)
- ✅ Ready for multi-agent deployment
- 🎯 Next: Full production system with all agents