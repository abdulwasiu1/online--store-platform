terraform {
  required_version = ">= 1.10.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 5.0, < 7.0"
    }
  }
  backend "s3" {
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = var.aws_region
  default_tags {
    tags = local.tags
  }
}

locals {
  name = "online-store-${var.environment}"
  tags = {
    Application = "online-store"
    Environment = var.environment
    ManagedBy   = "terraform"
    Owner       = "platform-team"
  }
}

module "network" {
  source               = "../../modules/network"
  name                 = local.name
  vpc_cidr             = var.vpc_cidr
  availability_zones   = var.availability_zones
  public_subnet_cidrs  = var.public_subnet_cidrs
  private_subnet_cidrs = var.private_subnet_cidrs
  tags                 = local.tags
}

module "ecr" {
  source = "../../modules/ecr"
  name   = "online-store-api"
  tags   = local.tags
}

module "eks" {
  source              = "../../modules/eks"
  name                = local.name
  subnet_ids          = module.network.private_subnet_ids
  node_instance_types = var.node_instance_types
  desired_nodes       = var.desired_nodes
  endpoint_public_access = var.endpoint_public_access
  jenkins_deploy_role_arn = var.jenkins_deploy_role_arn
  deployment_namespaces   = [var.environment]
  tags                = local.tags
}

module "rds" {
  source                        = "../../modules/rds"
  name                          = local.name
  vpc_id                        = module.network.vpc_id
  private_subnet_ids            = module.network.private_subnet_ids
  application_cidr_blocks       = [var.vpc_cidr]
  instance_class                = var.database_instance_class
  multi_az                      = var.multi_az
  deletion_protection           = var.deletion_protection
  tags                          = local.tags
}

output "ecr_repository_url" { value = module.ecr.repository_url }
output "eks_cluster_name" { value = module.eks.cluster_name }
output "rds_endpoint" { value = module.rds.endpoint }
output "rds_master_secret_arn" {
  value     = module.rds.master_secret_arn
  sensitive = true
}
